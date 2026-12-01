#!/usr/bin/env node
// bootstrap.mjs - read and check an Oloom bootstrap file (oloom_boot/oloom_bootstrap.md) locally.
// Node 18+, zero dependencies (node:* only).
//
// Commands (all print JSON on stdout):
//   check  [--boot oloom_boot/oloom_bootstrap.md]
//       Parses the file and checks it on this machine: paths exist, git remotes, URLs reachable
//       with the user's own git credentials, starting-information files and their types, duplicate
//       names, whether the folder Claude Code runs in is a git repository that should ignore
//       oloom_boot/ and code_for_oloom_kb/. All problems are returned together. Nothing is changed.
//   clone  [--boot ...]
//       Clones the listed URLs that aren't on disk yet (default code_for_oloom_kb/<repo>, or the
//       folder given after "|"), with the user's git credentials. Never touches an existing folder.
//   state  --org <organization> --app <application>   (JSON on stdin)
//       Merges { applicationId?, codebases: { <name>: { path, codebaseId? } } } into
//       ~/.oloom/<organization>/<application>.json, the machine state only this machine needs.
//
// URLs are printed without credentials. Repository identity is the remote URL normalized to
// host/owner/repo (the same rule the server applies).
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, mkdirSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve, basename, extname } from "node:path";
import { homedir } from "node:os";

const SUPPORTED = new Set([".md", ".markdown", ".txt"]);
const CLONE_DIR = "code_for_oloom_kb";
const PACK_RE = /^[a-z][a-z0-9-]{0,40}$/;

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

function expand(p, base) {
  const s = p.trim();
  if (s === "~" || s.startsWith("~/")) return join(homedir(), s.slice(1));
  return resolve(base, s);
}

function git(dir, args, { timeout = 15000 } = {}) {
  try {
    return execFileSync("git", dir ? ["-C", dir, ...args] : args, {
      encoding: "utf-8", timeout, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "echo" },
    }).trim();
  } catch {
    return null;
  }
}

// host/owner/repo, or "" when it isn't a git URL. Same rule as the server.
export function normalizeRepoUrl(url) {
  const u = String(url || "").trim();
  if (!u) return "";
  let host = "", path = "";
  if (u.includes("://")) {
    let p;
    try { p = new URL(u); } catch { return ""; }
    if (!["http:", "https:", "ssh:", "git:", "git+ssh:"].includes(p.protocol)) return "";
    host = p.hostname; path = decodeURIComponent(p.pathname);
  } else {
    const m = u.match(/^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/);
    if (!m) return "";
    host = m[1]; path = m[2];
  }
  path = path.replace(/^\/+|\/+$/g, "");
  if (path.endsWith(".git")) path = path.slice(0, -4);
  if (!host || !path.includes("/")) return "";
  return host.toLowerCase() + "/" + path;
}

function isUrl(s) {
  return /^(https?|ssh|git|git\+ssh):\/\//i.test(s) || /^[^@\s/]+@[^:\s/]+:/.test(s);
}

// A URL safe to print: credentials removed.
function display(url) {
  return String(url).replace(/^([a-z+]+:\/\/)[^@/]+@/i, "$1");
}

function repoName(url) {
  const n = normalizeRepoUrl(url);
  return n ? n.split("/").pop() : "";
}

// --- parsing -------------------------------------------------------------------------------------

export function parseBootstrap(text) {
  const sections = {};
  let cur = "_";
  for (const raw of text.split(/\r?\n/)) {
    const h = raw.match(/^##\s+(.+?)\s*$/);
    if (h) {
      cur = h[1].replace(/\(optional\)/i, "").trim().toLowerCase();
      sections[cur] = [];
      continue;
    }
    if (/^#\s/.test(raw)) continue;
    const t = raw.trim();
    if (!t || t.startsWith(">")) continue;
    const item = t.replace(/^[-*]\s*/, "").trim();
    if (!item) continue;
    (sections[cur] ||= []).push(item);
  }
  const kv = (lines, keyRe) => {
    for (const l of lines || []) {
      const m = l.match(/^([^:]+):\s*(.*)$/);
      if (m && keyRe.test(m[1].trim())) return m[2].trim();
    }
    return "";
  };
  const orgLines = sections["organization"] || [];
  const organization = kv(orgLines, /^organization$/i)
    || (orgLines.find((l) => !/^organization\s*:/i.test(l)) || "");
  const app = sections["application"] || [];
  return {
    organization,
    application: { name: kv(app, /^name$/i), description: kv(app, /^description/i) },
    repositories: sections["repositories"] || [],
    startingInformation: sections["starting information"] || [],
    importantAreas: sections["important areas"] || [],
    exclusions: sections["exclusions"] || [],
    domainPacks: (sections["domain packs"] || []).flatMap((l) => l.split(/[,\s]+/))
      .map((s) => s.trim().toLowerCase()).filter(Boolean),
    notes: (sections["notes"] || []).join("\n"),
  };
}

// --- checks --------------------------------------------------------------------------------------

function inspectDir(path) {
  const top = git(path, ["rev-parse", "--show-toplevel"]);
  if (!top) return { isGit: false };
  const remotes = (git(path, ["remote"]) || "").split("\n").filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  const url = remote ? git(path, ["remote", "get-url", remote]) : null;
  return {
    isGit: true, toplevel: top, remote: remote || null, url: url ? display(url) : null,
    repoUrl: url ? normalizeRepoUrl(url) : "",
    branch: git(path, ["rev-parse", "--abbrev-ref", "HEAD"]), headCommit: git(path, ["rev-parse", "HEAD"]),
  };
}

export function check(bootPath) {
  const boot = resolve(bootPath);
  const bootDir = dirname(boot);
  const base = dirname(bootDir); // the folder Claude Code runs in
  const problems = [], warnings = [];
  if (!existsSync(boot)) {
    return { bootFile: boot, problems: [`${boot} does not exist`], warnings, codebases: [] };
  }
  const b = parseBootstrap(readFileSync(boot, "utf-8"));
  if (!b.organization) problems.push("Organization is empty");
  if (!b.application.name) problems.push("Application name is empty");
  if (!b.repositories.length) problems.push("No repositories are listed");

  const codebases = [];
  for (const line of b.repositories) {
    if (isUrl(line.split("|")[0].trim())) {
      const [u, dest] = line.split("|").map((s) => s.trim());
      const name = repoName(u);
      const path = dest ? expand(dest, base) : join(base, CLONE_DIR, name || "repo");
      const cb = { name, sourceKind: "url", url: display(u), repoUrl: normalizeRepoUrl(u), path, line: display(line) };
      if (!cb.repoUrl) { problems.push(`${display(u)} is not a git repository URL`); codebases.push(cb); continue; }
      if (existsSync(path)) {
        const info = inspectDir(path);
        Object.assign(cb, { cloned: info.isGit, branch: info.branch || null, headCommit: info.headCommit || null });
        if (!info.isGit || info.repoUrl !== cb.repoUrl) {
          problems.push(`${path} already exists and is not a clone of ${cb.url}`);
        }
      } else {
        cb.cloned = false;
        const ok = git(null, ["ls-remote", "--exit-code", "-q", u, "HEAD"], { timeout: 30000 }) !== null;
        if (!ok) problems.push(`${cb.url} can't be reached with your git credentials`);
      }
      codebases.push(cb);
      continue;
    }
    const pm = line.match(/^(.+?):\s+(.+)$/);
    const entries = pm && !/^[a-z]:\\/i.test(line)
      ? pm[2].split(",").map((n) => n.trim()).filter(Boolean).map((n) => join(expand(pm[1], base), n))
      : [expand(line, base)];
    for (const path of entries) {
      const cb = { name: basename(path), sourceKind: "dir", path, line };
      if (!existsSync(path) || !statSync(path).isDirectory()) {
        problems.push(`${path} does not exist or is not a folder`);
        codebases.push(cb);
        continue;
      }
      const info = inspectDir(path);
      Object.assign(cb, { isGit: info.isGit, url: info.url || null, repoUrl: info.repoUrl || "",
                          branch: info.branch || null, headCommit: info.headCommit || null });
      if (!info.isGit) warnings.push(`${cb.name}: not a git repository; files are hashed directly and it is identified by name`);
      else if (!info.remote) warnings.push(`${cb.name}: git repository without a remote; identified by name`);
      else if (!cb.repoUrl) problems.push(`${cb.name}: remote ${info.url} is not a git repository URL`);
      if (info.isGit && realpathSync(info.toplevel) !== realpathSync(path)) {
        warnings.push(`${cb.name}: ${path} is inside the repository at ${info.toplevel}`);
      }
      codebases.push(cb);
    }
  }
  const seen = new Map();
  for (const cb of codebases) {
    const k = (cb.name || "").toLowerCase();
    if (k && seen.has(k)) problems.push(`Two repositories are named ${cb.name}; rename one folder or list it differently`);
    seen.set(k, true);
    if (cb.repoUrl && codebases.some((o) => o !== cb && o.repoUrl === cb.repoUrl) && !cb._dup) {
      codebases.filter((o) => o.repoUrl === cb.repoUrl).forEach((o) => { o._dup = true; });
      problems.push(`${cb.repoUrl} is listed twice`);
    }
  }
  codebases.forEach((cb) => delete cb._dup);

  // Exclusions: "repository: pattern".
  const exclusions = {};
  for (const l of b.exclusions) {
    const m = l.match(/^([^:\s]+):\s*(.+)$/);
    if (!m) { problems.push(`Exclusion "${l}" needs the form repository: pattern`); continue; }
    if (!seen.has(m[1].toLowerCase())) problems.push(`Exclusion "${l}" names an unknown repository ${m[1]}`);
    (exclusions[m[1]] ||= []).push(m[2].trim());
  }
  for (const p of b.domainPacks) if (!PACK_RE.test(p)) problems.push(`Domain pack "${p}" is not a valid name`);

  // Starting information: files dropped in oloom_boot/ plus listed paths.
  const starting = [];
  const add = (path, listed) => {
    if (starting.some((s) => s.path === path)) return;
    const ext = extname(path).toLowerCase();
    const exists = existsSync(path) && statSync(path).isFile();
    if (listed && !exists) problems.push(`Starting-information file ${path} does not exist`);
    starting.push({ path, name: basename(path), exists, supported: exists && SUPPORTED.has(ext),
                    sizeBytes: exists ? statSync(path).size : 0 });
  };
  for (const f of readdirSync(bootDir)) {
    const full = join(bootDir, f);
    if (f.startsWith(".") || resolve(full) === boot || !statSync(full).isFile()) continue;
    add(full, false);
  }
  for (const l of b.startingInformation) add(expand(l, base), true);
  for (const s of starting) {
    if (s.exists && !s.supported) warnings.push(`${s.name}: not read yet (only md and txt in this version)`);
  }

  // Is the folder Claude Code runs in a git repository? Then oloom_boot/ and clones should be ignored.
  const cwdGit = git(base, ["rev-parse", "--is-inside-work-tree"]) === "true";
  const gitignoreNeeded = [];
  if (cwdGit) {
    for (const f of ["oloom_boot", CLONE_DIR]) {
      if (f === CLONE_DIR && !codebases.some((c) => c.sourceKind === "url" && c.path.startsWith(join(base, CLONE_DIR)))) continue;
      if (git(base, ["check-ignore", "-q", f]) === null) gitignoreNeeded.push(f + "/");
    }
  }

  return {
    bootFile: boot, baseDir: base,
    organization: b.organization, application: b.application,
    codebases, exclusions, domainPacks: b.domainPacks, importantAreas: b.importantAreas,
    notes: b.notes, startingInformation: starting,
    workingDirIsGitRepo: cwdGit, gitignoreNeeded,
    problems, warnings,
  };
}

// --- clone ---------------------------------------------------------------------------------------

function clone(bootPath) {
  const res = check(bootPath);
  const out = [];
  for (const cb of res.codebases.filter((c) => c.sourceKind === "url" && c.cloned === false && c.repoUrl)) {
    const line = readFileSync(resolve(bootPath), "utf-8").split(/\r?\n/)
      .find((l) => l.includes("|") ? normalizeRepoUrl(l.replace(/^\s*[-*]\s*/, "").split("|")[0]) === cb.repoUrl
                                   : normalizeRepoUrl(l.replace(/^\s*[-*]\s*/, "").trim()) === cb.repoUrl);
    const url = line ? line.replace(/^\s*[-*]\s*/, "").split("|")[0].trim() : null;
    if (!url) { out.push({ name: cb.name, ok: false, error: "URL line not found" }); continue; }
    mkdirSync(dirname(cb.path), { recursive: true });
    const ok = git(null, ["clone", "--quiet", url, cb.path], { timeout: 600000 }) !== null;
    out.push({ name: cb.name, path: cb.path, url: display(url), ok, error: ok ? null : "git clone failed" });
  }
  return { cloned: out };
}

// --- machine state -------------------------------------------------------------------------------

function safe(s) {
  return String(s || "").trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "_";
}

function state(org, app) {
  if (!org || !app) throw new Error("state needs --org and --app");
  const input = JSON.parse(readFileSync(0, "utf-8") || "{}");
  const file = join(homedir(), ".oloom", safe(org), safe(app) + ".json");
  const cur = existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : {};
  const next = { ...cur, organization: org, application: app, updatedAt: new Date().toISOString() };
  if (input.applicationId) next.applicationId = input.applicationId;
  next.codebases = { ...(cur.codebases || {}) };
  for (const [name, v] of Object.entries(input.codebases || {})) {
    next.codebases[name] = { ...(next.codebases[name] || {}), ...v };
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  return { file, state: next };
}

// --- main ----------------------------------------------------------------------------------------

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const cmd = process.argv[2];
  const bootPath = arg("--boot", "oloom_boot/oloom_bootstrap.md");
  try {
    let out;
    if (cmd === "check") out = check(bootPath);
    else if (cmd === "clone") out = clone(bootPath);
    else if (cmd === "state") out = state(arg("--org"), arg("--app"));
    else {
      process.stderr.write("usage: bootstrap.mjs check|clone [--boot path] | state --org O --app A < json\n");
      process.exit(2);
    }
    process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  } catch (e) {
    process.stderr.write(String(e && e.message || e) + "\n");
    process.exit(1);
  }
}
