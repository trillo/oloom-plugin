#!/usr/bin/env node
// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
// census.mjs - the census of an Oloom code knowledge base (doc 363 §4). No AI, no network.
// Node 18+, zero dependencies (node:* only).
//
// For each codebase folder it lists the files the way prepass.mjs does (same exclusions; key and
// secret files are never read) and records, from framework packs (data files in ../packs/*.json):
//   - languages, frameworks, build modules and which other codebases each one depends on;
//   - main programs and run commands (Dockerfile, Procfile, scripts, manifests): deployable candidates;
//   - outbound connections implied by drivers and clients in build files (database, cache, queue, http);
//   - middleware definitions, their registrations and order hints, routes, schedules and listeners,
//     component scans, configuration files and the keys in them (key names only, never values),
//     schema / migration / model candidates, repository documents;
//   - an unclassified list: code that looks like a main program or middleware but that no pack
//     recognised, and code in languages no pack covers. The agent reads these by hand.
// Packs are data: copy one to <work>/packs/<name>.json (or pass --packs <dir>) to add or override
// patterns for an in-house framework; a local pack with the same name replaces the shipped one.
//
// Usage: node census.mjs <name>=<folder> [<name>=<folder>]... [--exclude [<name>:]<pattern>]...
//                        [--packs <dir>]... [--out census.json]
// An exclusion written "<name>: <pattern>" (the boot file's form) applies to that codebase only; a
// plain pattern applies to every codebase.
// Without --out the full result goes to stdout; with --out, stdout gets the summaries only. Each
// codebase's `summary` is what saveCodeCensus takes; `detail` stays on the machine for the structure
// pass to read.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { join, resolve, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { prepass, patternToRegex } from "./prepass.mjs";

export const CENSUS_VERSION = "census@0.2";
const HERE = dirname(fileURLToPath(import.meta.url));
const SHIPPED = join(HERE, "..", "packs");
const MAX_LIST = 400;
const IMPORT = /^\s*(import|package|using|from\s+\S+\s+import|require\s*\()\b/;
const COMMENT = /^\s*(\/\/|\/?\*|#(?!\[)|--\s)/; // comment lines (not Rust #[attr], not C# [attr])
const CODE_LANGS = new Set(["java", "kotlin", "scala", "groovy", "python", "javascript", "typescript", "go", "ruby",
  "php", "csharp", "c", "cpp", "rust", "swift", "objective-c", "dart", "vue", "svelte"]);
const SECRETISH = /((?:pass(?:word)?|secret|token|api[_-]?key|credential|private[_-]?key)\w*\s*[=:]\s*)\S+/gi;

// Python-style "(?i)" prefix → JS flag.
function rx(pattern) {
  let flags = "";
  let p = pattern;
  if (p.startsWith("(?i)")) { flags = "i"; p = p.slice(4); }
  return new RegExp(p, flags);
}
const globs = (list) => (list || []).map(patternToRegex).filter(Boolean);
const anyGlob = (res, path) => res.some((r) => r.test(path));
const redact = (s) => s.replace(SECRETISH, "$1***").trim().slice(0, 200);

export function loadPacks(extraDirs = []) {
  const packs = new Map();
  const local = new Set();
  const read = (dir, isLocal) => {
    if (!dir || !existsSync(dir)) return;
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
      let p;
      try { p = JSON.parse(readFileSync(join(dir, f), "utf-8")); } catch (e) { throw new Error(`pack ${join(dir, f)}: ${e.message}`); }
      p.name = p.name || basename(f, ".json");
      packs.set(p.name, p);
      if (isLocal) local.add(p.name);
    }
  };
  read(SHIPPED, false);
  for (const d of extraDirs) read(resolve(d), true);
  if (!packs.has("_common")) throw new Error("the _common pack is missing");
  return { packs, local };
}

function compile(pack) {
  const list = (k) => (pack[k] || []).map((m) => ({ ...m, re: rx(m.pattern) }));
  return {
    name: pack.name, languages: new Set(pack.languages || []), detect: (pack.detect || []).map(rx),
    frameworks: Object.entries(pack.frameworks || {}).map(([n, p]) => [n, rx(p)]),
    main: list("main"), middleware: list("middleware"), registration: list("registration"), route: list("route"),
    entry: list("entry"), wiring: list("wiring"), schema: list("schema"), browser: list("browser"),
    configFiles: ((pack.config || {}).files || []).map(rx), configKeys: ((pack.config || {}).keys || []).map((k) => rx("(?i)" + k)),
    defaultOrder: pack.defaultOrder || null,
  };
}

function moduleName(path, text) {
  const name = basename(path);
  let m;
  if (name === "pom.xml") {
    const noParent = text.replace(/<parent>[\s\S]*?<\/parent>/, "").replace(/<dependencies>[\s\S]*<\/dependencies>/, "");
    m = noParent.match(/<artifactId>\s*([^<\s]+)\s*<\/artifactId>/);
  } else if (name === "package.json") {
    try { return JSON.parse(text).name || null; } catch { return null; }
  } else if (name === "go.mod") m = text.match(/^module\s+(\S+)/m);
  else if (name === "Cargo.toml" || name === "pyproject.toml") m = text.match(/^\s*name\s*=\s*["']([^"']+)["']/m);
  else if (/^settings\.gradle/.test(name)) m = text.match(/rootProject\.name\s*=\s*["']([^"']+)["']/);
  else if (name === "setup.py") m = text.match(/name\s*=\s*["']([^"']+)["']/);
  else if (/\.(cs|fs)proj$/.test(name)) return basename(name).replace(/\.(cs|fs)proj$/, "");
  else if (name === "mix.exs") m = text.match(/app:\s*:(\w+)/);
  return m ? m[1] : null;
}

function packageScripts(path, text) {
  if (basename(path) !== "package.json") return [];
  try {
    const j = JSON.parse(text);
    const out = [];
    for (const k of ["start", "serve", "dev", "worker"]) if (j.scripts && j.scripts[k]) out.push({ path, line: 0, what: `npm script ${k}`, text: redact(j.scripts[k]) });
    if (j.main) out.push({ path, line: 0, what: "package main", text: j.main });
    if (j.bin) out.push({ path, line: 0, what: "package bin", text: typeof j.bin === "string" ? j.bin : Object.keys(j.bin).join(", ") });
    return out;
  } catch { return []; }
}

// One codebase.
export function censusOne(name, folder, { excludes = [], packs, local }) {
  const manifest = prepass(folder, { excludes, symbols: false });
  const root = manifest.repo.path;
  const common = packs.get("_common");
  const buildRes = globs(common.buildFiles), runRes = globs(common.runFiles), docRes = globs(common.docs), schemaRes = globs(common.schemaFiles);
  const runMarkers = (common.runMarkers || []).map((m) => ({ ...m, re: rx(m.pattern) }));
  const schemaDdl = (common.schema || []).map((m) => ({ ...m, re: rx(m.pattern) }));
  const suspectMain = ((common.suspects || {}).main || []).map((m) => ({ ...m, re: rx(m.pattern) }));
  const suspectMw = ((common.suspects || {}).middleware || []).map((m) => ({ ...m, re: rx(m.pattern) }));
  const outboundKeys = Object.entries(common.outbound || {}).map(([k, v]) => [k.toLowerCase(), v]);

  const texts = new Map();
  const text = (p) => { if (!texts.has(p)) texts.set(p, readFileSync(join(root, p), "utf-8")); return texts.get(p); };
  const langs = manifest.stats.byLanguage;

  // Which packs apply: a language the pack covers is present and a detect pattern matches a file of
  // that language or a build file.
  const candidates = [...packs.values()].filter((p) => p.name !== "_common").map(compile).filter((p) => [...p.languages].some((l) => langs[l]));
  const active = [];
  for (const p of candidates) {
    const hit = manifest.files.some((f) => (p.languages.has(f.language) || anyGlob(buildRes, f.path)) && p.detect.some((re) => re.test(text(f.path))));
    if (hit) active.push(p);
  }

  const d = { buildModules: [], run: [], mains: [], middleware: [], registration: [], routes: [], entries: [], wiring: [],
    config: [], schema: [], docs: [], unclassified: [], browser: [] };
  const frameworks = new Set();
  const outbound = new Set();
  const push = (arr, item) => { if (arr.length < MAX_LIST) arr.push(item); };

  for (const f of manifest.files) {
    const p = f.path;
    const isBuild = anyGlob(buildRes, p), isRun = anyGlob(runRes, p);
    if (anyGlob(docRes, p)) push(d.docs, p);
    if (!isBuild && !isRun && !CODE_LANGS.has(f.language) && !anyGlob(schemaRes, p) && !active.some((a) => a.configFiles.some((re) => re.test(p)) || (f.language === "xml" && a.languages.has("xml")))) continue;
    const t = text(p);
    const lines = t.split("\n");

    if (isBuild) {
      push(d.buildModules, { path: p, name: moduleName(p, t) });
      const low = t.toLowerCase();
      for (const [k, v] of outboundKeys) if (low.includes(k)) outbound.add(v);
      for (const s of packageScripts(p, t)) push(d.run, s);
    }
    if (isRun) lines.forEach((ln, i) => { for (const m of runMarkers) if (m.re.test(ln)) { push(d.run, { path: p, line: i + 1, what: m.what, text: redact(ln) }); break; } });
    if (anyGlob(schemaRes, p)) {
      let ddl = 0;
      lines.forEach((ln) => { if (schemaDdl.some((m) => m.re.test(ln))) ddl++; });
      push(d.schema, { path: p, line: 0, what: ddl ? `schema file (${ddl} DDL statements)` : "schema or migration file" });
    }

    // Configuration files: key names that matter to structure (never values).
    for (const a of active) {
      if (!a.configFiles.some((re) => re.test(p))) continue;
      const keys = [];
      const yaml = /\.ya?ml$/i.test(p);
      const stack = []; // [indent, key] for YAML nesting
      lines.forEach((ln, i) => {
        if (/^\s*(#|\/\/|;|$)/.test(ln)) return;
        const km = ln.match(/^(\s*)(?:-\s+)?["']?([A-Za-z_][\w.\-\[\]]*)["']?\s*[:=]/);
        if (!km) return;
        let key = km[2];
        if (yaml) {
          const ind = km[1].length;
          if (/^---/.test(ln)) stack.length = 0;
          while (stack.length && stack[stack.length - 1][0] >= ind) stack.pop();
          stack.push([ind, km[2]]);
          key = stack.map((s) => s[1]).join(".");
        }
        if (a.configKeys.some((re) => re.test(key))) keys.push({ line: i + 1, key });
      });
      const leaves = keys.filter((k) => !keys.some((o) => o.key.startsWith(k.key + ".")));
      push(d.config, { path: p, pack: a.name, keys: leaves.slice(0, 60) });
      break;
    }

    const mine = active.filter((a) => a.languages.has(f.language));
    // XML counts as code only where a pack reads it (an Android manifest, a navigation graph)
    const markup = f.language === "xml" && mine.length > 0;
    if (!CODE_LANGS.has(f.language) && !markup) continue;
    for (const a of mine) for (const [fw, re] of a.frameworks) if (!frameworks.has(fw) && re.test(t)) frameworks.add(fw);

    let packMain = false, packMw = false;
    lines.forEach((ln, i) => {
      if (COMMENT.test(ln) || IMPORT.test(ln)) return;
      const at = { path: p, line: i + 1 };
      for (const a of mine) {
        for (const m of a.main) if (m.re.test(ln)) { push(d.mains, { ...at, kind: m.what, pack: a.name }); packMain = true; }
        for (const m of a.middleware) if (m.re.test(ln)) { push(d.middleware, { ...at, what: m.what, pack: a.name }); packMw = true; }
        for (const m of a.registration) if (m.re.test(ln)) push(d.registration, { ...at, what: m.what, pack: a.name, text: redact(ln) });
        for (const m of a.route) if (m.re.test(ln)) push(d.routes, { ...at, what: m.what, pack: a.name });
        for (const m of a.entry) if (m.re.test(ln)) push(d.entries, { ...at, what: m.what, type: m.type || "other", pack: a.name });
        for (const m of a.wiring) if (m.re.test(ln)) push(d.wiring, { ...at, what: m.what, pack: a.name, text: redact(ln) });
        for (const m of a.schema) if (m.re.test(ln)) push(d.schema, { ...at, what: m.what, pack: a.name });
        // web and mobile apps: browser and device markers (stored data, raw HTML, permissions, bundled settings); no values
        for (const m of a.browser) if (m.re.test(ln)) push(d.browser, { ...at, what: m.what, type: m.type || "other", pack: a.name });
      }
    });
    if (markup) continue;
    // Suspects no pack explained.
    lines.forEach((ln, i) => {
      if (COMMENT.test(ln)) return;
      if (!packMw) for (const m of suspectMw) if (m.re.test(ln)) push(d.unclassified, { path: p, line: i + 1, what: m.what });
    });
    if (!packMain) for (const m of suspectMain) if (lines.some((ln) => m.re.test(ln))) { d.mains.push({ path: p, line: lines.findIndex((ln) => m.re.test(ln)) + 1, kind: m.what, pack: "_common" }); break; }
  }

  // Code in languages no active pack covers.
  const covered = new Set(active.flatMap((a) => [...a.languages]));
  for (const [lang, n] of Object.entries(langs)) {
    if (CODE_LANGS.has(lang) && !covered.has(lang)) push(d.unclassified, { path: "", line: 0, what: `${n} ${lang} files: no pack covers ${lang}` });
  }

  const deployableCandidates = [];
  const seen = new Set();
  for (const r of d.run) { const k = r.path + "|" + r.text; if (!seen.has(k)) { seen.add(k); deployableCandidates.push({ source: r.path, line: r.line, what: r.what, command: r.text }); } }
  for (const m of d.mains) { const k = m.path; if (!seen.has(k)) { seen.add(k); deployableCandidates.push({ source: m.path, line: m.line, what: m.kind }); } }

  return {
    name, path: root, repo: manifest.repo,
    detail: { ...d, defaultOrder: Object.fromEntries(active.filter((a) => a.defaultOrder).map((a) => [a.name, a.defaultOrder])) },
    summary: {
      name, files: manifest.stats.files,
      languages: Object.fromEntries(Object.entries(langs).filter(([l]) => CODE_LANGS.has(l)).sort((a, b) => b[1] - a[1])),
      frameworks: [...frameworks].sort(), buildModules: [...new Set(d.buildModules.map((b) => b.name).filter(Boolean))],
      dependsOn: [], mains: d.mains.slice(0, 50).map(({ path, line, kind }) => ({ path, line, kind })),
      deployableCandidates: deployableCandidates.slice(0, 50), outbound: [...outbound].sort(),
      middleware: d.middleware.length, routes: d.routes.length, configFiles: d.config.length, schemaCandidates: d.schema.length,
      browser: d.browser.reduce((c, b) => ({ ...c, [b.type]: (c[b.type] || 0) + 1 }), {}),
      unclassified: d.unclassified.slice(0, 200), packs: active.map((a) => a.name), localPacks: active.map((a) => a.name).filter((n) => local.has(n)),
    },
  };
}

// Codebases that name another codebase's module in their build files depend on it.
function linkDependencies(results) {
  for (const r of results) {
    const own = new Set(r.summary.buildModules);
    const buildTexts = r.detail.buildModules.map((b) => {
      let t = "";
      try { t = readFileSync(join(r.path, b.path), "utf-8"); } catch { return ""; }
      t = t.replace(/<!--[\s\S]*?-->/g, "").replace(/^\s*(#|\/\/).*$/gm, "");
      // Maven: only artifactIds count (descriptions and URLs name other projects too).
      if (basename(b.path) === "pom.xml") return (t.match(/<artifactId>[^<]+<\/artifactId>/g) || []).join("\n");
      return t;
    }).join("\n");
    for (const o of results) {
      if (o === r) continue;
      const names = o.summary.buildModules.filter((n) => !own.has(n) && n.length > 2);
      const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (names.some((n) => new RegExp(`(^|[^\\w.-])${esc(n)}([^\\w.-]|$)`).test(buildTexts))) r.summary.dependsOn.push(o.name);
    }
  }
}

// "<name>: <pattern>" with <name> one of the codebases applies to that codebase only; anything else
// (a plain pattern, or a prefix that names no codebase) applies to all of them.
export function scopeExcludes(excludes, names) {
  const known = new Set(names);
  const all = [], by = new Map(names.map((n) => [n, []]));
  for (const e of excludes) {
    const k = e.indexOf(":");
    const name = k > 0 ? e.slice(0, k).trim() : "";
    if (known.has(name) && e.slice(k + 1).trim()) by.get(name).push(e.slice(k + 1).trim());
    else all.push(e);
  }
  return (name) => [...all, ...(by.get(name) || [])];
}

export function census(codebases, { excludes = [], packDirs = [] } = {}) {
  const { packs, local } = loadPacks(packDirs);
  const forCodebase = scopeExcludes(excludes, codebases.map((c) => c.name));
  const results = codebases.map(({ name, folder }) => censusOne(name, folder, { excludes: forCodebase(name), packs, local }));
  linkDependencies(results);
  return { censusVersion: CENSUS_VERSION, generatedAt: new Date().toISOString(), packs: [...packs.keys()].filter((n) => n !== "_common"), codebases: results };
}

// --- main ----------------------------------------------------------------------------------------

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  const codebases = [], excludes = [], packDirs = [];
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--exclude") excludes.push(argv[++i]);
    else if (a === "--packs") packDirs.push(argv[++i]);
    else if (a === "--out") out = argv[++i];
    else if (a.includes("=")) { const k = a.indexOf("="); codebases.push({ name: a.slice(0, k), folder: a.slice(k + 1) }); }
    else { process.stderr.write(`unexpected argument ${a}\n`); process.exit(2); }
  }
  if (!codebases.length) {
    process.stderr.write("usage: census.mjs <name>=<folder>... [--exclude [name:]pattern]... [--packs dir]... [--out census.json]\n");
    process.exit(2);
  }
  try {
    const r = census(codebases, { excludes, packDirs });
    if (out) {
      mkdirSync(dirname(resolve(out)), { recursive: true });
      writeFileSync(out, JSON.stringify(r, null, 1) + "\n");
      process.stdout.write(JSON.stringify({ out: resolve(out), codebases: r.codebases.map((c) => c.summary) }, null, 2) + "\n");
    } else process.stdout.write(JSON.stringify(r, null, 2) + "\n");
  } catch (e) {
    process.stderr.write(String(e && e.message || e) + "\n");
    process.exit(1);
  }
}
