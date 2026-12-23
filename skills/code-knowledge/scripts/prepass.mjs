#!/usr/bin/env node
// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
// prepass.mjs - the mechanical pre-pass of an Oloom code inventory scan (no AI).
// Node 18+, zero dependencies (node:* only).
//
// For one repository folder it builds the manifest the scan starts from:
//   - the files to scan, after three exclusion layers: git decides first (tracked plus untracked
//     files that aren't gitignored), then the default deny-list (dependency, build and tool folders,
//     minified files, lock files, binaries, files over 1 MB, keys and certificates), then the
//     bootstrap's exclusions for this repository (gitignore syntax);
//   - each file's content hash (git hash-object of the file as it is on disk; for committed,
//     unchanged files that is git's blob id), whether it differs from HEAD or is untracked
//     (`uncommitted`), language, size and line count;
//   - symbols found by regex per language, and triggers found by framework detectors (Spring,
//     JAX-RS, Flask/FastAPI, Express, Go net/http), with detectedBy = detector:<name>;
//   - configuration keys read by the code (Spring @Value / @ConfigurationProperties, environment
//     variables);
//   - the repository's normalized remote URL, the folder's subpath inside it (monorepos), branch, HEAD
//     commit and default branch (origin/HEAD);
//   - with --since <commit>: renames between that commit and HEAD;
//   - log calls and swallowed errors (logs.mjs), each with its enclosing symbol: level, how it logs
//     (logger, wrapper, audit), message template and arguments, whether it sits in an error handler;
//     wrappers and audit helpers from --log-wrapper / --audit-helper (the knowledge base's logging setup), and
//     logger objects the logging lanes name from --log-receiver (a field like _auditLogger);
//   - the security checklist (checks.mjs): per file, the rules whose pattern a line matches
//     (`checks: [{ rule, lines }]`), and `checkRules`, the table of the rules that hit; core rules plus the
//     knowledge base's own (--rules <listCodeCheckRules result>);
//   - excluded folders (one entry each, with a file count) and excluded or uncertain files, each
//     with a reason. Files that may be generated are reported as uncertain, not scanned.
// Folders that aren't git repositories are walked directly and hashed the way git does.
//
// Usage: node prepass.mjs <repo-folder> [--exclude <pattern>]... [--since <commit>]
//                         [--only <path or pattern>]... [--out manifest.json] [--no-symbols]
//                         [--rules app-rules.json] [--no-checks] [--no-logs]
//                         [--log-wrapper Name]... [--audit-helper Name]... [--log-receiver Name]...
// --only lists just the chosen files, for an on-demand scan (startCodeScan scanType "on-demand").
// Without --out the manifest goes to stdout; with --out, stdout gets a short summary: requested (how many of each
// list arrived), written (files in the manifest) and unmatchedOnly (--only entries that matched no file).
// --config settings.json takes the same settings as JSON (args.mjs): { "only": [...], "logReceiver": [...],
// "logWrapper": [...], "auditHelper": [...], "exclude": [...], "rules": "app-rules.json", "noChecks": true }; use it
// for long lists. An unknown flag, an empty value or a stray argument stops the script; so does an --only list
// that matches no file.
import { parseArgs, unmatchedOnly } from "./args.mjs";
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, openSync, readSync, closeSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, extname, basename } from "node:path";
import { createHash } from "node:crypto";
import { normalizeRepoUrl } from "./bootstrap.mjs";
import { CORE_RULES, CHECKS_VERSION, compileRules, runChecks, ruleTable, appRules, withLogNames } from "./checks.mjs";
import { LOGS_VERSION, extractLogs } from "./logs.mjs";

export const PREPASS_VERSION = "prepass@0.3";
const MAX_BYTES = 1024 * 1024;

const DENY_DIRS = new Set(["node_modules", "bower_components", "vendor", ".venv", "venv", "site-packages",
  "__pycache__", ".gradle", ".m2", "target", "build", "dist", "out", "Pods", ".next", "coverage",
  ".git", ".idea", ".vscode", ".terraform", ".tox", ".mypy_cache", ".pytest_cache", "DerivedData"]);
// Folder names that are usually build output but sometimes hold committed scripts.
const AMBIGUOUS_DIRS = new Set(["build", "out", "dist", "target", "coverage"]);
const LOCK_FILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json",
  "poetry.lock", "Pipfile.lock", "Cargo.lock", "Gemfile.lock", "composer.lock", "go.sum", "gradle.lockfile",
  "packages.lock.json", "bun.lockb", "uv.lock"]);
const KEY_EXT = new Set([".p12", ".pfx", ".pem", ".key", ".jks", ".keystore", ".crt", ".cer", ".der", ".asc", ".gpg"]);
const KEY_NAMES = new Set(["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", ".env", ".netrc", ".npmrc", ".pypirc"]);
const BINARY_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".webp", ".tif", ".tiff", ".psd",
  ".zip", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".tar", ".jar", ".war", ".ear", ".class", ".so",
  ".dylib", ".dll", ".exe", ".bin", ".o", ".a", ".lib", ".pyc", ".pyo", ".wasm", ".pdf", ".doc", ".docx",
  ".xls", ".xlsx", ".ppt", ".pptx", ".mp3", ".mp4", ".mov", ".avi", ".wav", ".ttf", ".otf", ".woff",
  ".woff2", ".eot", ".sqlite", ".db", ".dat", ".parquet", ".avro"]);
const LANG = {
  ".java": "java", ".kt": "kotlin", ".kts": "kotlin", ".scala": "scala", ".groovy": "groovy",
  ".py": "python", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascript",
  ".ts": "typescript", ".tsx": "typescript", ".go": "go", ".rb": "ruby", ".php": "php", ".cs": "csharp",
  ".c": "c", ".h": "c", ".cc": "cpp", ".cpp": "cpp", ".hpp": "cpp", ".rs": "rust", ".swift": "swift", ".dart": "dart",
  ".m": "objective-c", ".mm": "objective-c", ".sql": "sql", ".sh": "shell", ".bash": "shell", ".ps1": "powershell",
  ".json": "json", ".yaml": "yaml", ".yml": "yaml", ".xml": "xml", ".properties": "properties",
  ".toml": "toml", ".ini": "ini", ".gradle": "groovy", ".md": "markdown", ".html": "html", ".css": "css",
  ".scss": "css", ".vue": "vue", ".svelte": "svelte", ".tf": "terraform", ".proto": "protobuf",
  ".graphql": "graphql", ".dockerfile": "docker",
};
const GENERATED_MARK = /@generated|do not edit|code generated by|auto-?generated|this file was generated/i;
const GENERATED_DIR = /(^|\/)(generated|gen|autogen|generated-sources|__generated__)\//i;

// --- helpers -------------------------------------------------------------------------------------

function git(dir, args, opts = {}) {
  try {
    return execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf-8", maxBuffer: 512 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, ...opts,
    });
  } catch {
    return null;
  }
}

function language(path) {
  const name = basename(path);
  if (name === "Dockerfile" || name.startsWith("Dockerfile.")) return "docker";
  if (name === "Makefile") return "make";
  return LANG[extname(path).toLowerCase()] || "other";
}

function blobHash(buf) {
  return createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

function looksBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function headBytes(file, n = 2048) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(n);
    const got = readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

// gitignore-style pattern → RegExp over repo-relative paths ('/' separated). Negation not supported.
export function patternToRegex(pattern) {
  let p = pattern.trim();
  if (!p || p.startsWith("#") || p.startsWith("!")) return null;
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.replace(/\/+$/, "");
  const anchored = p.startsWith("/") || p.includes("/");
  p = p.replace(/^\/+/, "");
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*") {
      if (p[i + 1] === "*") {
        const slashAfter = p[i + 2] === "/";
        re += slashAfter ? "(?:.*/)?" : ".*";
        i += slashAfter ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  const tail = dirOnly ? "/.*" : "(?:/.*)?";
  return new RegExp((anchored ? "^" : "(?:^|.*/)") + re + tail + "$");
}

function walk(root, rel = "", out = [], skipped = []) {
  for (const ent of readdirSync(join(root, rel), { withFileTypes: true })) {
    const r = rel ? rel + "/" + ent.name : ent.name;
    if (ent.isSymbolicLink()) continue;
    if (ent.isDirectory()) {
      if (DENY_DIRS.has(ent.name)) { skipped.push(r); continue; }
      walk(root, r, out, skipped);
    } else if (ent.isFile()) out.push(r);
  }
  return { files: out, skippedDirs: skipped };
}

function countUnder(root, rel) {
  let n = 0;
  const stack = [join(root, rel)];
  while (stack.length && n < 200000) {
    const d = stack.pop();
    let ents;
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.isDirectory()) stack.push(join(d, e.name));
      else if (e.isFile()) n++;
    }
  }
  return n;
}

// --- symbols and detectors ----------------------------------------------------------------------

const JAVA_TYPE = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*((?:public|protected|private|abstract|final|static|sealed|non-sealed|strictfp)\s+)*(class|interface|enum|record|@interface)\s+(\w+)/;
// Return type: a name with optional generics and array brackets. Commas only inside <...>, so an argument
// continuation line ("userId, str(x),") is never read as a declaration.
const JAVA_METHOD = /^\s*((?:public|protected|private|static|final|abstract|synchronized|native|default|transient)\s+)*(?:<[^>]*>\s+)?([\w.$]+(?:\s*<[^;{}()]*>)?(?:\[\])*)\s+(\w+)\s*\(/;
const JAVA_NOT_METHOD = new Set(["if", "for", "while", "switch", "catch", "return", "new", "else", "throw", "do", "try", "synchronized", "super", "this"]);

function annotationArgs(text) {
  // First string literal, or value = / path = / topics = / cron = string.
  const named = text.match(/(?:value|path|topics|cron|fixedRate|fixedDelay|fixedRateString|fixedDelayString)\s*=\s*(?:\{?\s*)("([^"]*)"|[\w.]+)/);
  if (named) return named[2] !== undefined ? named[2] : named[1];
  const lit = text.match(/"([^"]*)"/);
  return lit ? lit[1] : "";
}

function httpMethodOf(ann, text) {
  const m = ann.match(/^(Get|Post|Put|Delete|Patch)Mapping$/);
  if (m) return m[1].toUpperCase();
  const rm = text.match(/RequestMethod\.(\w+)/);
  return rm ? rm[1] : "ANY";
}

function joinPath(a, b) {
  const x = (a || "").replace(/\/+$/, ""), y = (b || "").replace(/^\/*/, "/");
  const out = (x + (b ? y : "")) || "/";
  return out.startsWith("/") ? out : "/" + out;
}

// Brace-depth tracking that ignores strings, chars and comments.
function braceDeltas(lines) {
  let inBlock = false;
  return lines.map((line) => {
    let d = 0, opens = 0;
    const startIn = inBlock; // the line begins inside a /* ... */ comment
    for (let i = 0; i < line.length; i++) {
      const c = line[i], n = line[i + 1];
      if (inBlock) { if (c === "*" && n === "/") { inBlock = false; i++; } continue; }
      if (c === "/" && n === "*") { inBlock = true; i++; continue; }
      if (c === "/" && n === "/") break;
      if (c === '"' || c === "'" || c === "`") {
        const q = c; i++;
        while (i < line.length && line[i] !== q) { if (line[i] === "\\") i++; i++; }
        continue;
      }
      if (c === "{") { d++; opens++; } else if (c === "}") d--;
    }
    return { d, opens, startIn };
  });
}

// A line that starts inside a block comment, or is a comment line, holds no declarations.
function isCommentLine(delta, trimmed) {
  return delta.startIn || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*");
}

function endLine(lines, deltas, start) {
  let depth = 0, seen = false;
  for (let i = start; i < lines.length; i++) {
    if (!seen && deltas[i].opens === 0 && /;\s*$/.test(lines[i])) return i + 1; // abstract / interface method
    depth += deltas[i].d;
    if (deltas[i].opens) seen = true;
    if (seen && depth <= 0) return i + 1;
  }
  return lines.length;
}

function javaSymbols(text) {
  const lines = text.split("\n");
  const deltas = braceDeltas(lines);
  const symbols = [], triggers = [], configKeys = [];
  const stack = []; // {name, depth, prefix, jaxPath}
  let depth = 0, pending = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    while (stack.length && depth < stack[stack.length - 1].depth) stack.pop();
    if (isCommentLine(deltas[i], t)) { depth += deltas[i].d; continue; } // commented-out code is not code
    if (t.startsWith("@")) {
      // Collect a (possibly multi-line) annotation.
      let ann = t, j = i;
      let bal = (ann.match(/\(/g) || []).length - (ann.match(/\)/g) || []).length;
      while (bal > 0 && j + 1 < lines.length) { j++; ann += " " + lines[j].trim(); bal = (ann.match(/\(/g) || []).length - (ann.match(/\)/g) || []).length; }
      const name = (ann.match(/^@([\w.]+)/) || [])[1] || "";
      pending.push({ name: name.split(".").pop(), text: ann, line: i + 1 });
      const rest = ann.replace(/^@[\w.]+(\([^)]*\))?\s*/, "");
      for (let k = i; k <= j; k++) depth += deltas[k].d;
      i = j;
      if (!rest || !/(class|interface|enum|record|\(|\s\w+\s*;)/.test(rest)) continue;
    } else {
      depth += deltas[i].d;
    }
    const decl = t.startsWith("@") ? t.replace(/^(@[\w.]+(\([^)]*\))?\s*)+/, "") : t;
    const tm = decl.match(JAVA_TYPE) || line.match(JAVA_TYPE);
    if (tm) {
      const name = tm[3];
      const outer = stack.length ? stack[stack.length - 1].name + "." : "";
      const full = outer + name;
      const reqMap = pending.find((a) => a.name === "RequestMapping");
      const jax = pending.find((a) => a.name === "Path");
      // Symbol kinds stay within the server's vocabulary (KbSymbol.kind): enums are classes, annotation types interfaces.
      const kindMap = { class: "class", interface: "interface", enum: "class", record: "class", "@interface": "interface" };
      const isEntity = pending.some((a) => ["Entity", "Table", "Document", "MappedSuperclass"].includes(a.name));
      symbols.push({ name: full, kind: isEntity ? "entity" : kindMap[tm[2]] || "class", lineStart: i + 1,
        lineEnd: endLine(lines, deltas, i), signature: decl.replace(/\s*\{.*$/, "").trim(),
        exported: /\bpublic\b/.test(tm[1] || "") || !stack.length, annotations: pending.map((a) => a.name) });
      const cp = pending.find((a) => a.name === "ConfigurationProperties");
      if (cp) configKeys.push({ key: annotationArgs(cp.text) + ".*", symbol: full, line: cp.line, source: "@ConfigurationProperties" });
      const lastSym = symbols[symbols.length - 1];
      // A type that opens and closes on one line (record Gate(...) {}, class X {}) has no body to enter.
      if (!(deltas[i].opens && lastSym.lineEnd === i + 1)) {
        stack.push({ name: full, depth: depth + (deltas[i].opens ? 0 : 1), prefix: reqMap ? annotationArgs(reqMap.text) : "",
                     jaxPath: jax ? annotationArgs(jax.text) : "" });
        if (deltas[i].opens) stack[stack.length - 1].depth = depth;
      }
      pending = [];
      continue;
    }
    const mm = decl.match(JAVA_METHOD);
    if (mm && stack.length && !JAVA_NOT_METHOD.has(mm[3]) && !JAVA_NOT_METHOD.has(mm[2]) && !/^\s*(return|new|else)\b/.test(decl)) {
      const cls = stack[stack.length - 1];
      const name = cls.name + "." + mm[3];
      let sig = decl, k = i;
      while (!/\)/.test(sig) && k + 1 < lines.length && k < i + 15) { k++; sig += " " + lines[k].trim(); }
      sig = sig.replace(/\s*(\{.*|;)\s*$/, "").replace(/\s+/g, " ").trim();
      const sym = { name, kind: "method", lineStart: pending.length ? pending[0].line : i + 1,
        lineEnd: endLine(lines, deltas, i), signature: sig, exported: /\bpublic\b/.test(mm[1] || ""),
        annotations: pending.map((a) => a.name) };
      for (const a of pending) {
        if (/^(Get|Post|Put|Delete|Patch|Request)Mapping$/.test(a.name)) {
          sym.kind = "endpoint";
          triggers.push({ symbol: name, type: "http", detail: `${httpMethodOf(a.name, a.text)} ${joinPath(cls.prefix, annotationArgs(a.text))}`,
            line: a.line, detectedBy: "detector:spring-mvc", confidence: "high" });
        } else if (/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)$/.test(a.name) && (cls.jaxPath || pending.some((p) => p.name === "Path"))) {
          const sub = pending.find((p) => p.name === "Path");
          sym.kind = "endpoint";
          triggers.push({ symbol: name, type: "http", detail: `${a.name} ${joinPath(cls.jaxPath, sub ? annotationArgs(sub.text) : "")}`,
            line: a.line, detectedBy: "detector:jax-rs", confidence: "high" });
        } else if (a.name === "Scheduled") {
          sym.kind = "handler";
          triggers.push({ symbol: name, type: "schedule", detail: a.text.replace(/^@Scheduled\s*/, "").replace(/^\(|\)$/g, "") || "scheduled",
            line: a.line, detectedBy: "detector:spring-scheduled", confidence: "high" });
        } else if (a.name === "KafkaListener" || a.name === "RabbitListener" || a.name === "JmsListener" || a.name === "SqsListener") {
          sym.kind = "handler";
          triggers.push({ symbol: name, type: "event", detail: `${a.name.replace("Listener", "").toLowerCase()} ${annotationArgs(a.text)}`.trim(),
            line: a.line, detectedBy: "detector:spring-" + a.name.toLowerCase(), confidence: "high" });
        } else if (a.name === "EventListener" || a.name === "TransactionalEventListener") {
          sym.kind = "handler";
          const param = (sig.match(/\(\s*(?:final\s+)?([\w.<>]+)/) || [])[1] || "";
          triggers.push({ symbol: name, type: "event", detail: `application-event ${param}`.trim(),
            line: a.line, detectedBy: "detector:spring-event-listener", confidence: "high" });
        }
      }
      symbols.push(sym);
      pending = [];
      continue;
    }
    if (t && !t.startsWith("@") && !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*")) pending = [];
  }
  // Configuration keys: @Value("${key:default}") and environment lookups.
  const ln = lineIndex(text);
  for (const m of text.matchAll(/@Value\(\s*"\$\{([^}:]+)(?::[^}]*)?\}"/g)) {
    configKeys.push({ key: m[1], symbol: enclosing(symbols, ln(m.index)), line: ln(m.index), source: "@Value" });
  }
  for (const m of text.matchAll(/System\.getenv\(\s*"([^"]+)"\s*\)/g)) {
    configKeys.push({ key: m[1], symbol: enclosing(symbols, ln(m.index)), line: ln(m.index), source: "env" });
  }
  for (const m of text.matchAll(/(?:getProperty|getRequiredProperty)\(\s*"([\w.\-]+)"/g)) {
    configKeys.push({ key: m[1], symbol: enclosing(symbols, ln(m.index)), line: ln(m.index), source: "property" });
  }
  return { symbols, triggers, configKeys };
}

function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return (offset) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}

function enclosing(symbols, line) {
  let best = null;
  for (const s of symbols) {
    if (s.lineStart <= line && line <= s.lineEnd && (!best || s.lineStart >= best.lineStart)) best = s;
  }
  return best ? best.name : null;
}

function indentEnd(lines, start) {
  const ind = (lines[start].match(/^\s*/) || [""])[0].length;
  let end = start;
  for (let i = start + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if ((lines[i].match(/^\s*/) || [""])[0].length <= ind) break;
    end = i;
  }
  return end + 1;
}

function pythonSymbols(text) {
  const lines = text.split("\n");
  const symbols = [], triggers = [], configKeys = [];
  const stack = []; // {name, indent}
  let decorators = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ind = (line.match(/^\s*/) || [""])[0].length;
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    while (stack.length && ind <= stack[stack.length - 1].indent) stack.pop();
    if (t.startsWith("@")) { decorators.push({ text: t, line: i + 1 }); continue; }
    const m = t.match(/^(async\s+def|def|class)\s+(\w+)\s*([(:].*)?$/);
    if (m) {
      const outer = stack.length ? stack[stack.length - 1].name + "." : "";
      const name = outer + m[2];
      const kind = m[1] === "class" ? "class" : stack.length ? "method" : "function";
      const sym = { name, kind, lineStart: decorators.length ? decorators[0].line : i + 1, lineEnd: indentEnd(lines, i),
        signature: t.replace(/:\s*$/, ""), exported: !m[2].startsWith("_"), annotations: decorators.map((d) => d.text.split("(")[0]) };
      for (const d of decorators) {
        const r = d.text.match(/^@\w+(?:\.\w+)*\.(get|post|put|delete|patch|route|api_route)\(\s*["']([^"']+)["'](.*)$/i);
        if (r) {
          let method = r[1].toUpperCase();
          if (method === "ROUTE" || method === "API_ROUTE") method = ((r[3].match(/methods\s*=\s*\[\s*["'](\w+)/) || [])[1] || "ANY").toUpperCase();
          sym.kind = "endpoint";
          triggers.push({ symbol: name, type: "http", detail: `${method} ${r[2]}`, line: d.line, detectedBy: "detector:python-web", confidence: "high" });
        }
        if (/^@\w+(\.\w+)*\.(task|shared_task)\b|^@shared_task\b/.test(d.text)) {
          sym.kind = "handler";
          triggers.push({ symbol: name, type: "event", detail: "celery task", line: d.line, detectedBy: "detector:celery", confidence: "medium" });
        }
      }
      symbols.push(sym);
      if (m[1] === "class" || kind !== "method") stack.push({ name, indent: ind });
      decorators = [];
      continue;
    }
    decorators = [];
  }
  const ln = lineIndex(text);
  for (const m of text.matchAll(/os\.(?:environ\.get|getenv)\(\s*["']([^"']+)["']|os\.environ\[\s*["']([^"']+)["']\s*\]/g)) {
    configKeys.push({ key: m[1] || m[2], symbol: enclosing(symbols, ln(m.index)), line: ln(m.index), source: "env" });
  }
  return { symbols, triggers, configKeys };
}

function jsSymbols(text) {
  const lines = text.split("\n");
  const deltas = braceDeltas(lines);
  const symbols = [], triggers = [], configKeys = [];
  let cls = null, clsEnd = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (cls && i + 1 > clsEnd) cls = null;
    if (isCommentLine(deltas[i], t)) continue;
    let m;
    if ((m = t.match(/^(export\s+)?(default\s+)?(abstract\s+)?class\s+(\w+)/))) {
      cls = m[4]; clsEnd = endLine(lines, deltas, i);
      symbols.push({ name: cls, kind: "class", lineStart: i + 1, lineEnd: clsEnd, signature: t.replace(/\s*\{.*$/, ""), exported: !!m[1] });
    } else if ((m = t.match(/^(export\s+)?(default\s+)?(async\s+)?function\s*\*?\s*(\w+)\s*\(/))) {
      symbols.push({ name: m[4], kind: "function", lineStart: i + 1, lineEnd: endLine(lines, deltas, i), signature: t.replace(/\s*\{.*$/, ""), exported: !!m[1] });
    } else if ((m = t.match(/^(export\s+)?(const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(async\s+)?(\([^)]*\)|\w+)\s*(?::[^=]+)?=>/))) {
      symbols.push({ name: m[3], kind: "function", lineStart: i + 1, lineEnd: endLine(lines, deltas, i), signature: t.replace(/\s*\{.*$/, "").replace(/=>.*$/, "=>"), exported: !!m[1] });
    } else if (cls && (m = t.match(/^(public\s+|private\s+|protected\s+|static\s+|async\s+|get\s+|set\s+)*(\w+)\s*\([^)]*\)?\s*(?::[^{]+)?\{\s*$/)) && !["if", "for", "while", "switch", "catch", "constructor"].includes(m[2])) {
      symbols.push({ name: cls + "." + m[2], kind: "method", lineStart: i + 1, lineEnd: endLine(lines, deltas, i), signature: t.replace(/\s*\{.*$/, ""), exported: !/private/.test(m[1] || "") });
    }
    const r = t.match(/^(\w+)\.(get|post|put|delete|patch|all|use)\(\s*["'`]([^"'`]+)["'`]/);
    if (r && ["app", "router", "server", "api", "routes"].includes(r[1]) && r[2] !== "use") {
      triggers.push({ symbol: enclosing(symbols, i + 1), type: "http", detail: `${r[2] === "all" ? "ANY" : r[2].toUpperCase()} ${r[3]}`,
        line: i + 1, detectedBy: "detector:express", confidence: "high" });
    }
  }
  const ln = lineIndex(text);
  for (const m of text.matchAll(/process\.env\.(\w+)|process\.env\[\s*["'](\w+)["']\s*\]/g)) {
    configKeys.push({ key: m[1] || m[2], symbol: enclosing(symbols, ln(m.index)), line: ln(m.index), source: "env" });
  }
  return { symbols, triggers, configKeys };
}

function goSymbols(text) {
  const lines = text.split("\n");
  const deltas = braceDeltas(lines);
  const symbols = [], triggers = [], configKeys = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (isCommentLine(deltas[i], t)) continue;
    let m;
    if ((m = t.match(/^func\s+(?:\(\s*\w+\s+\*?(\w+)(?:\[[^\]]*\])?\s*\)\s*)?(\w+)\s*\(/))) {
      const name = m[1] ? m[1] + "." + m[2] : m[2];
      symbols.push({ name, kind: m[1] ? "method" : "function", lineStart: i + 1, lineEnd: endLine(lines, deltas, i),
        signature: t.replace(/\s*\{\s*$/, ""), exported: /^[A-Z]/.test(m[2]) });
    } else if ((m = t.match(/^type\s+(\w+)\s+(struct|interface)\b/))) {
      symbols.push({ name: m[1], kind: m[2] === "struct" ? "class" : "interface", lineStart: i + 1, lineEnd: endLine(lines, deltas, i),
        signature: t.replace(/\s*\{\s*$/, ""), exported: /^[A-Z]/.test(m[1]) });
    }
    const r = t.match(/\.(HandleFunc|Handle|GET|POST|PUT|DELETE|PATCH)\(\s*"([^"]+)"/);
    if (r) {
      const method = /^(GET|POST|PUT|DELETE|PATCH)$/.test(r[1]) ? r[1] : (r[2].match(/^(GET|POST|PUT|DELETE|PATCH)\s/) || [])[1] || "ANY";
      triggers.push({ symbol: enclosing(symbols, i + 1), type: "http", detail: `${method} ${r[2].replace(/^\w+\s+/, "")}`,
        line: i + 1, detectedBy: "detector:go-http", confidence: "high" });
    }
  }
  const ln = lineIndex(text);
  for (const m of text.matchAll(/os\.(?:Getenv|LookupEnv)\(\s*"([^"]+)"/g)) {
    configKeys.push({ key: m[1], symbol: enclosing(symbols, ln(m.index)), line: ln(m.index), source: "env" });
  }
  return { symbols, triggers, configKeys };
}

export function extract(lang, text) {
  if (lang === "java") return javaSymbols(text);
  if (lang === "python") return pythonSymbols(text);
  if (lang === "javascript" || lang === "typescript") return jsSymbols(text);
  if (lang === "go") return goSymbols(text);
  return { symbols: [], triggers: [], configKeys: [] };
}

// --- manifest ------------------------------------------------------------------------------------

export function prepass(repoDir, { excludes = [], since = null, symbols = true, only = [], checks = true, rules: checkRuleList = [],
                                   logs = true, logWrappers = [], auditHelpers = [], logReceivers = [] } = {}) {
  const root = resolve(repoDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`${root} is not a folder`);
  const isGit = (git(root, ["rev-parse", "--is-inside-work-tree"]) || "").trim() === "true";
  const top = isGit ? (git(root, ["rev-parse", "--show-toplevel"]) || "").trim() : root;
  // A folder inside a repository (a monorepo application) is a codebase of its own: only this folder
  // is listed, file paths stay relative to it, and subpath (its place in the repository) is part of
  // the codebase identity.
  const subpath = isGit && realpathSync(top) !== realpathSync(root)
    ? realpathSync(root).slice(realpathSync(top).length + 1).split("\\").join("/") : "";
  const repo = { path: root, isGit, remoteUrl: "", subpath, branch: null, headCommit: null, defaultBranch: null };
  const warnings = [];

  const excludedFolders = new Map(); // folder -> {path, reason, fileCount}
  const excludedFiles = [];
  const uncertain = [];
  let gitignoredFiles = 0; // loose ignored files (.DS_Store, IDE files): counted, not listed
  let candidates = [];
  let changed = new Set();
  let indexHash = new Map();

  if (isGit) {
    const remotes = (git(root, ["remote"]) || "").split("\n").filter(Boolean);
    const remote = remotes.includes("origin") ? "origin" : remotes[0];
    if (remote) repo.remoteUrl = normalizeRepoUrl((git(root, ["remote", "get-url", remote]) || "").trim());
    repo.branch = (git(root, ["rev-parse", "--abbrev-ref", "HEAD"]) || "").trim() || null;
    repo.headCommit = (git(root, ["rev-parse", "HEAD"]) || "").trim() || null;
    repo.defaultBranch = (git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]) || "").trim() || null;

    // Layer 1: git. Paths are relative to `root` (git -C root ... lists relative to cwd with --full-name off).
    const listed = (git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."]) || "").split("\0").filter(Boolean);
    candidates = [...new Set(listed)].filter((p) => existsSync(join(root, p)));
    for (const line of (git(root, ["ls-files", "-s", "-z", "--", "."]) || "").split("\0")) {
      const m = line.match(/^\d+ ([0-9a-f]{40}) \d\t(.+)$/);
      if (m) indexHash.set(m[2], m[1]);
    }
    // Uncommitted: differs from HEAD (staged or not) or untracked.
    const diff = repo.headCommit ? (git(root, ["diff", "--name-only", "-z", "HEAD", "--", "."]) || "") : "";
    const relPrefix = (git(root, ["rev-parse", "--show-prefix"]) || "").trim();
    for (const p of diff.split("\0").filter(Boolean)) changed.add(relPrefix && p.startsWith(relPrefix) ? p.slice(relPrefix.length) : p);
    for (const p of (git(root, ["ls-files", "-z", "--others", "--exclude-standard", "--", "."]) || "").split("\0").filter(Boolean)) changed.add(p);
    if (!repo.headCommit) candidates.forEach((p) => changed.add(p));
    // Gitignored folders: one entry each, with a file count.
    for (const p of (git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", "."]) || "").split("\0").filter(Boolean)) {
      if (p.endsWith("/")) {
        const folder = p.replace(/\/$/, "");
        const n = countUnder(root, folder);
        if (n) excludedFolders.set(folder, { path: folder, reason: "gitignored", fileCount: n });
      } else {
        gitignoredFiles++;
      }
    }
  } else {
    const w = walk(root);
    candidates = w.files;
    for (const d of w.skippedDirs) excludedFolders.set(d, { path: d, reason: "deny-list", fileCount: countUnder(root, d) });
    warnings.push("Not a git repository: files are hashed directly and only the deny-list and bootstrap exclusions apply");
  }

  // Layer 3 patterns (bootstrap), compiled once.
  const rules = [];
  for (const pat of excludes) {
    const re = patternToRegex(pat);
    if (re) rules.push({ pattern: pat, re, count: 0 });
    else if (pat.trim().startsWith("!")) warnings.push(`Exclusion "${pat}": negation is not supported; ignored`);
  }

  // --only: an on-demand scan of chosen files (exact paths or gitignore-style patterns).
  const onlyRes = only.map((p) => patternToRegex(p)).filter(Boolean);
  const onlySet = new Set(only);
  const files = [];
  const toHash = [];
  for (const rel of candidates.sort()) {
    if (only.length && !onlySet.has(rel) && !onlyRes.some((re) => re.test(rel))) continue;
    const segs = rel.split("/");
    // Layer 2: deny-list folders.
    const di = segs.slice(0, -1).findIndex((s) => DENY_DIRS.has(s));
    if (di >= 0 && AMBIGUOUS_DIRS.has(segs[di]) && isGit && indexHash.has(rel)) {
      // A committed file in a folder named like build output: could be scripts; a person decides.
      uncertain.push({ path: rel, reason: `uncertain: committed file in a "${segs[di]}" folder (build output or code?)` });
      continue;
    }
    if (di >= 0) {
      const folder = segs.slice(0, di + 1).join("/");
      const f = excludedFolders.get(folder) || { path: folder, reason: "deny-list", fileCount: 0 };
      if (f.reason === "deny-list") f.fileCount++;
      excludedFolders.set(folder, f);
      continue;
    }
    const name = segs[segs.length - 1];
    const ext = extname(name).toLowerCase();
    if (KEY_EXT.has(ext) || KEY_NAMES.has(name) || /^\.env\./.test(name)) { excludedFiles.push({ path: rel, reason: "key or secret file (never read)" }); continue; }
    const rule = rules.find((r) => r.re.test(rel));
    if (rule) { rule.count++; continue; }
    if (LOCK_FILES.has(name)) { excludedFiles.push({ path: rel, reason: "lock file" }); continue; }
    if (/\.min\.(js|css)$/i.test(name) || /\.(map)$/i.test(name)) { excludedFiles.push({ path: rel, reason: "minified or source map" }); continue; }
    if (BINARY_EXT.has(ext)) { excludedFiles.push({ path: rel, reason: "binary" }); continue; }
    const full = join(root, rel);
    const st = statSync(full);
    if (st.size > MAX_BYTES) { excludedFiles.push({ path: rel, reason: "over 1 MB" }); continue; }
    const head = headBytes(full);
    if (looksBinary(head)) { excludedFiles.push({ path: rel, reason: "binary" }); continue; }
    const headText = head.toString("utf-8").split("\n").slice(0, 8).join("\n");
    if (GENERATED_MARK.test(headText)) { uncertain.push({ path: rel, reason: "uncertain: marked as generated" }); continue; }
    if (GENERATED_DIR.test(rel)) { uncertain.push({ path: rel, reason: "uncertain: possibly generated (folder name)" }); continue; }
    const entry = { path: rel, contentHash: null, uncommitted: changed.has(rel), language: language(rel), sizeBytes: st.size, lineCount: 0 };
    files.push(entry);
    if (!isGit || entry.uncommitted || !indexHash.has(rel)) toHash.push(entry);
    else entry.contentHash = indexHash.get(rel);
  }
  for (const r of rules) if (r.count) excludedFolders.set("pattern:" + r.pattern, { path: r.pattern, reason: "bootstrap exclusion", fileCount: r.count });
  // One entry per excluded folder: drop folders inside another excluded folder.
  for (const k of [...excludedFolders.keys()]) {
    if ([...excludedFolders.keys()].some((o) => o !== k && !o.startsWith("pattern:") && k.startsWith(o + "/"))) excludedFolders.delete(k);
  }

  // Hash what isn't a clean committed file: git hash-object (applies the repository's filters), or directly.
  if (toHash.length) {
    if (isGit) {
      const out = git(root, ["hash-object", "--stdin-paths"], { input: toHash.map((f) => f.path).join("\n") + "\n" });
      const hashes = (out || "").trim().split("\n");
      toHash.forEach((f, i) => { f.contentHash = hashes[i] || blobHash(readFileSync(join(root, f.path))); });
    } else {
      for (const f of toHash) f.contentHash = blobHash(readFileSync(join(root, f.path)));
    }
  }

  // Lines, symbols, triggers, configuration keys.
  const totals = { symbols: 0, triggers: 0, configKeys: 0, checks: 0, filesWithChecks: 0, logs: 0, filesWithLogs: 0, swallowed: 0 };
  const compiled = checks ? compileRules(withLogNames([...CORE_RULES, ...checkRuleList], [...logWrappers, ...auditHelpers, ...logReceivers]))
    : { rules: [], errors: [] };
  for (const e of compiled.errors) warnings.push(`check ${e}`);
  const usedRules = new Set();
  for (const f of files) {
    const text = readFileSync(join(root, f.path), "utf-8");
    f.lineCount = text.length ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0;
    let fileSymbols = [];
    if (symbols) {
      const x = extract(f.language, text);
      fileSymbols = x.symbols;
      if (x.symbols.length) f.symbols = x.symbols;
      if (x.triggers.length) f.triggers = x.triggers;
      if (x.configKeys.length) f.configKeys = x.configKeys;
      totals.symbols += x.symbols.length; totals.triggers += x.triggers.length; totals.configKeys += x.configKeys.length;
    }
    if (logs) {
      const lg = extractLogs(f.language, text, { wrappers: logWrappers, auditHelpers, receivers: logReceivers });
      if (lg.logs.length) {
        f.logs = lg.logs.map((l) => ({ ...l, symbol: enclosing(fileSymbols, l.line) }));
        totals.logs += lg.logs.length; totals.filesWithLogs += 1;
      }
      if (lg.swallowed.length) {
        f.swallowed = lg.swallowed.map((w) => ({ ...w, symbol: enclosing(fileSymbols, w.line) }));
        totals.swallowed += lg.swallowed.length;
      }
    }
    if (compiled.rules.length) {
      const hits = runChecks(compiled.rules, f.path, f.language, text, { hasEntry: !!(f.triggers && f.triggers.length) });
      if (hits.length) {
        f.checks = hits;
        totals.checks += hits.length; totals.filesWithChecks += 1;
        hits.forEach((h) => usedRules.add(h.rule));
      }
    }
  }

  // Renames since the last scanned commit.
  let renames = [];
  if (isGit && since && repo.headCommit) {
    const out = git(root, ["diff", "-M", "--name-status", "-z", `${since}..HEAD`, "--", "."]);
    if (out === null) warnings.push(`Could not compare with ${since} (not in this clone?); renames are not reported`);
    else {
      const parts = out.split("\0").filter(Boolean);
      for (let i = 0; i < parts.length; i++) {
        if (/^R\d*$/.test(parts[i])) {
          // git reports paths from the repository root; the manifest's are relative to this folder.
          const pre = subpath ? subpath + "/" : "";
          const [from, to] = [parts[i + 1], parts[i + 2]];
          if (from.startsWith(pre) && to.startsWith(pre)) {
            renames.push({ from: from.slice(pre.length), to: to.slice(pre.length), similarity: Number(parts[i].slice(1)) || null });
          }
          i += 2;
        }
        else if (/^C\d*$/.test(parts[i])) i += 2;
        else i += 1;
      }
    }
  }

  const byLang = {};
  for (const f of files) byLang[f.language] = (byLang[f.language] || 0) + 1;
  return {
    prepassVersion: PREPASS_VERSION, checksVersion: checks ? CHECKS_VERSION : null, logsVersion: logs ? LOGS_VERSION : null,
    logging: logs ? { wrappers: logWrappers, auditHelpers, receivers: logReceivers } : null, partial: only.length > 0,
    generatedAt: new Date().toISOString(), repo,
    stats: { files: files.length, lines: files.reduce((a, f) => a + f.lineCount, 0),
             uncommitted: files.filter((f) => f.uncommitted).length, byLanguage: byLang,
             excludedFolders: excludedFolders.size, excludedFiles: excludedFiles.length, gitignoredFiles, uncertain: uncertain.length, ...totals },
    files, renames, checkRules: ruleTable(compiled.rules, usedRules),
    excluded: { folders: [...excludedFolders.values()].sort((a, b) => a.path.localeCompare(b.path)), files: excludedFiles },
    uncertain, warnings,
  };
}

// --- main ----------------------------------------------------------------------------------------

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const SPEC = { "--exclude": "list", "--only": "list", "--since": "value", "--out": "value", "--no-symbols": "flag",
    "--no-checks": "flag", "--no-logs": "flag", "--log-wrapper": "list", "--log-receiver": "list",
    "--audit-helper": "list", "--rules": "value" };
  const { opts: a, positionals, errors } = parseArgs(process.argv.slice(2), SPEC);
  const repoDir = positionals[0] || null, out = a.out;
  if (!repoDir) errors.push("the repository folder is missing");
  if (errors.length) {
    process.stderr.write(errors.map((e) => "error: " + e).join("\n") + "\n"
      + "usage: prepass.mjs <repo-folder> [--config settings.json] [--exclude pattern]... [--since commit] [--only path]... [--out file] [--no-symbols] [--rules file] [--no-checks] [--no-logs] [--log-wrapper Name]... [--audit-helper Name]... [--log-receiver Name]...\n");
    process.exit(2);
  }
  const opts = { excludes: a.exclude, since: a.since, symbols: !a.noSymbols, only: a.only, checks: !a.noChecks,
    rules: [], logs: !a.noLogs, logWrappers: a.logWrapper, auditHelpers: a.auditHelper, logReceivers: a.logReceiver };
  try {
    if (a.rules) opts.rules = appRules(JSON.parse(readFileSync(a.rules, "utf-8")));
  } catch (e) {
    process.stderr.write(`error: --rules ${a.rules}: ${e.message}\n`);
    process.exit(2);
  }
  try {
    const m = prepass(repoDir, opts);
    // What was asked for against what was written, so a list lost on the way shows at once.
    const requested = { only: opts.only.length, logWrappers: opts.logWrappers.length, logReceivers: opts.logReceivers.length,
      auditHelpers: opts.auditHelpers.length, excludes: opts.excludes.length };
    const unmatched = unmatchedOnly(opts.only, (m.files || []).map((f) => f.path), patternToRegex);
    if (opts.only.length && !(m.files || []).length) {
      process.stderr.write(`error: --only named ${opts.only.length} path(s) and none is a file of the scan: ${unmatched.slice(0, 10).join(", ")}\n`);
      process.exit(1);
    }
    if (out) {
      writeFileSync(out, JSON.stringify(m) + "\n");
      process.stdout.write(JSON.stringify({ out: resolve(out), repo: m.repo, requested, written: (m.files || []).length,
        ...(unmatched.length ? { unmatchedOnly: unmatched } : {}), stats: m.stats, warnings: m.warnings }, null, 2) + "\n");
    } else {
      process.stdout.write(JSON.stringify(m, null, 2) + "\n");
    }
  } catch (e) {
    process.stderr.write(String(e && e.message || e) + "\n");
    process.exit(1);
  }
}
