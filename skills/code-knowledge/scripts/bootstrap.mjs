#!/usr/bin/env node
// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
// bootstrap.mjs - read and check an Oloom bootstrap file (oloom_boot/oloom_bootstrap.md) locally.
// Node 18+, zero dependencies (node:* only).
//
// Commands (all print JSON on stdout):
//   check  [--boot oloom_boot/oloom_bootstrap.md]
//       Parses the file and checks it on this machine: every repository line is a local folder that
//       exists; its git remote and, for a folder inside a repository (a monorepo application), its
//       subpath; starting-information files and their types; duplicate names and identities; whether
//       the folder Claude Code runs in is a git repository that should ignore oloom_boot/. All
//       problems are returned together. Nothing is changed.
//   state  --org <organization> --app <application>   (JSON on stdin)
//       Merges { applicationId?, codebases: { <name>: { path, codebaseId? } } } into
//       ~/.oloom/<organization>/<application>.json, the machine state only this machine needs.
//
// Codebases are local folders only: to keep the knowledge base's copy apart from a working copy,
// clone the repository a second time and list that folder. Identity is the folder's git remote,
// normalized to host/owner/repo (the same rule the server applies), plus its subpath inside the
// repository. URLs are printed without credentials.
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, mkdirSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve, basename, extname } from "node:path";
import { homedir } from "node:os";

const SUPPORTED = new Set([".md", ".markdown", ".txt"]);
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

// Files the boot procedure writes into oloom_boot/ that are not starting information.
const BOOT_FILES = new Set(["how_to_write_the_boot_file.md"]);

// --- parsing -------------------------------------------------------------------------------------

export function parseBootstrap(text) {
  const sections = {};
  let cur = "_";
  for (const raw of text.split(/\r?\n/)) {
    const h = raw.match(/^##\s+(.+?)\s*$/);
    if (h) {
      cur = h[1].replace(/\((optional|rough)\)/gi, "").trim().toLowerCase();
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
    kindText: kv(app, /^kind$/i),
    // a web app's "Servers it calls": one line each, "<API base URL or client>: <server> (<knowledge base>)"
    serversItCalls: sections["servers it calls"] || [],
    // "Boot repositories" is the current heading; "Starting points" is how older boot files name the same list
    startingPoints: [...(sections["boot repositories"] || []), ...(sections["starting points"] || [])],
    about: (sections["about the application"] || []).join("\n"),
    howTheyConnect: (sections["how they connect"] || sections["how they connect (rough)"] || []).join("\n"),
    foundByAgent: sections["found by the agent"] || [],
    startingInformation: sections["starting information"] || [],
    importantAreas: sections["important areas"] || [],
    exclusions: sections["exclusions"] || [],
    domainPacks: (sections["domain packs"] || []).flatMap((l) => l.split(/[,\s]+/))
      .map((s) => s.trim().toLowerCase()).filter(Boolean),
    notes: (sections["notes"] || []).join("\n"),
    logging: (sections["logging"] || []).join("\n"),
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

// The folder's path inside its repository ('' for the repository root), '/'-separated.
export function subpathOf(toplevel, folder) {
  const top = realpathSync(toplevel), f = realpathSync(folder);
  if (f === top) return "";
  return f.startsWith(top + "/") ? f.slice(top.length + 1).split("\\").join("/") : "";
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
  if (!b.startingPoints.length) problems.push("No boot repositories are listed: put the repository folders under Boot repositories, one per line starting with \"- \"");

  // A line is "<folder> (main: X)" (starting points) or "<folder> — <reason>" (found by the agent);
  // "<parent>: a, b" lists several folders under one parent.
  const lines = [
    ...b.startingPoints.map((l) => ({ l, role: "starting-point" })),
    ...b.foundByAgent.map((l) => ({ l, role: "found" })),
  ];
  const codebases = [];
  const absolute = (l) => /^(~([\/]|$)|\/|[a-z]:[\\/]|\\\\)/i.test(l.trim());
  for (const l of [...b.startingPoints, ...b.foundByAgent, ...b.startingInformation]) {
    if (absolute(l)) warnings.push(`${l.trim()}: write folders relative to the work directory (${base}); `
      + `Oloom refuses absolute and home paths when the boot file is saved`);
  }
  for (const { l: full, role } of lines) {
    let line = full, main = null, reason = null;
    const rm = line.match(/^(.+?)\s+(?:—|–|--)\s+(.+)$/);
    if (rm) { line = rm[1].trim(); reason = rm[2].trim(); }
    const mm = line.match(/^(.+?)\s*\(main:\s*([^)]+)\)\s*$/i);
    if (mm) { line = mm[1].trim(); main = mm[2].trim(); }
    if (isUrl(line.split("|")[0].trim())) {
      problems.push(`${display(line)}: list a local folder, not a URL. Clone the repository (a second clone `
        + `if you want the knowledge base's copy apart from your working copy) and put that folder here`);
      continue;
    }
    const pm = line.match(/^(.+?):\s+(.+)$/);
    const entries = pm && !/^[a-z]:\\/i.test(line)
      ? pm[2].split(",").map((n) => n.trim()).filter(Boolean).map((n) => join(expand(pm[1], base), n))
      : [expand(line, base)];
    for (const path of entries) {
      const cb = { name: basename(path), path, line: full, role, ...(main ? { main } : {}), ...(reason ? { reason } : {}) };
      if (!existsSync(path) || !statSync(path).isDirectory()) {
        problems.push(`${path} does not exist or is not a folder`);
        codebases.push(cb);
        continue;
      }
      const info = inspectDir(path);
      Object.assign(cb, { isGit: info.isGit, url: info.url || null, repoUrl: info.repoUrl || "",
                          subpath: info.isGit ? subpathOf(info.toplevel, path) : "",
                          branch: info.branch || null, headCommit: info.headCommit || null });
      if (!info.isGit) warnings.push(`${cb.name}: not a git repository; files are hashed directly and it is identified by name`);
      else if (!info.remote) warnings.push(`${cb.name}: git repository without a remote; identified by name`);
      else if (!cb.repoUrl) problems.push(`${cb.name}: remote ${info.url} is not a git repository URL`);
      codebases.push(cb);
    }
  }
  const seen = new Map();
  for (const cb of codebases) {
    const k = (cb.name || "").toLowerCase();
    if (k && seen.has(k)) problems.push(`Two repositories are named ${cb.name}; rename one folder or list it differently`);
    seen.set(k, true);
    const same = (o) => o.repoUrl === cb.repoUrl && (o.subpath || "") === (cb.subpath || "");
    if (cb.repoUrl && codebases.some((o) => o !== cb && same(o)) && !cb._dup) {
      codebases.filter(same).forEach((o) => { o._dup = true; });
      problems.push(`${cb.repoUrl}${cb.subpath ? " folder " + cb.subpath : ""} is listed twice`);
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

  // Kind: "Server" (default), "Web app" or "Mobile app"; sent to createKbApplication as server | web-app | mobile-app.
  const kindText = (b.kindText || "").trim().toLowerCase().replace(/[\s_]+/g, "-");
  const kind = !kindText || /^server/.test(kindText) ? "server" : /^web(-?app)?$/.test(kindText) ? "web-app"
    : /^mobile(-?app)?$/.test(kindText) ? "mobile-app" : null;
  if (!kind) problems.push(`Kind "${b.kindText}" must be Server, Web app or Mobile app`);
  if (kind === "server" && b.serversItCalls.length) {
    warnings.push("Servers it calls is for a web or mobile app; set Kind: Web app or Mobile app, or remove the section");
  }
  if ((kind === "web-app" || kind === "mobile-app") && !b.serversItCalls.length) {
    warnings.push("A web or mobile app's boot file lists the servers it calls (Servers it calls); none are listed");
  }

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
    if (f.startsWith(".") || resolve(full) === boot || BOOT_FILES.has(f) || !statSync(full).isFile()) continue;
    add(full, false);
  }
  for (const l of b.startingInformation) add(expand(l, base), true);
  for (const s of starting) {
    if (s.exists && !s.supported) warnings.push(`${s.name}: not read yet (only md and txt in this version)`);
  }

  // Is the folder Claude Code runs in a git repository? Then oloom_boot/ should be ignored.
  const cwdGit = git(base, ["rev-parse", "--is-inside-work-tree"]) === "true";
  const gitignoreNeeded = [];
  if (cwdGit && git(base, ["check-ignore", "-q", "oloom_boot"]) === null) gitignoreNeeded.push("oloom_boot/");

  return {
    bootFile: boot, baseDir: base,
    organization: b.organization,
    application: { name: b.application.name, description: b.application.description, kind: kind || "server" },
    serversItCalls: b.serversItCalls,
    codebases, howTheyConnect: b.howTheyConnect, exclusions, domainPacks: b.domainPacks, importantAreas: b.importantAreas,
    notes: b.notes, startingInformation: starting,
    workingDirIsGitRepo: cwdGit, gitignoreNeeded,
    problems, warnings,
  };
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
    else if (cmd === "state") out = state(arg("--org"), arg("--app"));
    else {
      process.stderr.write("usage: bootstrap.mjs check [--boot path] | state --org O --app A < json\n");
      process.exit(2);
    }
    process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  } catch (e) {
    process.stderr.write(String(e && e.message || e) + "\n");
    process.exit(1);
  }
}
