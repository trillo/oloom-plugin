#!/usr/bin/env node
// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
// plan_batches.mjs - turn a prepass.mjs manifest into what a scan needs. Node 18+, zero dependencies.
//
// Commands:
//   start <manifest.json> --out <start-inputs.json>
//       Writes the startCodeScan inputs as JSON: { repoUrl, branch, headCommit, defaultBranch, manifest,
//       checkRules, renames, excluded, uncertain } - the manifest without symbols (with each file's check hits) -
//       and prints { file, size, files }. The file is uploaded (prepareKbUpload with codebaseId and purpose
//       "scan-start", then PUT) and named in startCodeScan fromFile: the manifest never passes through the model.
//       Without --out the inputs are printed (for a look, not to pass to the tool).
//   plan <manifest.json> <startCodeScan-result.json> [--important <prefix-or-glob>]... [--out-dir dir]
//         [--max-files 40] [--max-chars 60000]
//       Writes one file per batch (batch-001.json, ...) with, for each file to read, the pre-pass facts
//       (symbols, triggers, configuration keys, log calls and swallowed errors) the agent starts from and the security checks it must
//       answer (each with the rule's title and question), and prints the plan.
//       Order: important areas first, then entry points (files with triggers, controllers, handlers,
//       listeners), services, data access and models, configuration, the rest; tests last. Within an
//       order group files stay together by folder, so related files are read in the same batch.
//   logs <manifest.json> [--out-dir dir] [--max-files 40] [--max-chars 60000] [--include-tests]
//       The logging pass's add mode: one file per batch (logs-001.json, ...) with the files that have log calls
//       or swallowed errors, each with its hash, symbols, log calls and swallowed errors, grouped by folder; tests
//       are left out unless --include-tests. Prints the plan.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { patternToRegex } from "./prepass.mjs";

function load(p) {
  let doc = JSON.parse(readFileSync(p, "utf-8"));
  // Accept a raw tool response ({ok, result: {data}}) or the data itself.
  while (doc && typeof doc === "object" && !("files" in doc) && !("toScan" in doc) && (doc.result || doc.data)) {
    doc = doc.result || doc.data;
  }
  return doc;
}

function args(argv) {
  const out = { _: [], important: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--important") out.important.push(argv[++i]);
    else if (a.startsWith("--")) out[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
    else out._.push(a);
  }
  return out;
}

export function startInputs(m) {
  return {
    repoUrl: m.repo.remoteUrl || "", subpath: m.repo.subpath || "", branch: m.repo.branch, headCommit: m.repo.headCommit,
    defaultBranch: m.repo.defaultBranch,
    manifest: m.files.map((f) => ({ path: f.path, contentHash: f.contentHash, uncommitted: f.uncommitted,
      sizeBytes: f.sizeBytes, language: f.language, lineCount: f.lineCount, ...(f.checks ? { checks: f.checks } : {}) })),
    checkRules: m.checkRules || [],
    renames: m.partial ? [] : (m.renames || []).map((r) => ({ from: r.from, to: r.to })),
    ...(m.partial ? { scanType: "on-demand" } : {}),
    excluded: m.excluded, uncertain: m.uncertain,
  };
}

const TEST = /(^|\/)(test|tests|__tests__|spec|specs)\/|(Test|Tests|Spec|IT)\.\w+$|[._-](test|spec)\.\w+$/;
const ENTRY = /(Controller|Resource|Endpoint|Handler|Listener|Consumer|Router|Routes|Api|Servlet|Filter|Job|Scheduler|Task)\.\w+$|(^|\/)(controllers?|handlers?|routes?|api|endpoints?|jobs?)\//i;
const SERVICE = /(Service|Manager|Facade|UseCase|Interactor|Processor|Engine)\.\w+$|(^|\/)services?\//i;
const DATA = /(Repository|Dao|DAO|Mapper|Store|Entity|Model|Schema|Record|Dto|DTO)\.\w+$|(^|\/)(models?|entities|entity|domain|repositor(y|ies)|dao|migrations?|schema)\//i;
const CONFIG = /(Config|Configuration|Settings|Properties|Env)\.\w+$|\.(ya?ml|properties|toml|ini|json|xml)$|(^|\/)config\//i;

export function rank(f, important) {
  if (important.some((re) => re.test(f.path))) return 0;
  if (TEST.test(f.path)) return 6;
  // Classify by the file name and its own folder only: package paths often contain words like
  // "service" for the whole repository.
  const segs = f.path.split("/");
  const near = segs.slice(-2).join("/");
  if ((f.triggers && f.triggers.length) || ENTRY.test(near)) return 1;
  if (SERVICE.test(near)) return 2;
  if (DATA.test(near) || (f.symbols || []).some((s) => s.kind === "entity")) return 3;
  if (CONFIG.test(near)) return 4;
  return 5;
}

export function planLogs(m, { maxFiles = 40, maxChars = 60000, includeTests = false } = {}) {
  const files = m.files.filter((f) => ((f.logs || []).length || (f.swallowed || []).length) &&
                                      (includeTests || !TEST.test(f.path)));
  files.sort((a, b) => dirname(a.path).localeCompare(dirname(b.path)) || a.path.localeCompare(b.path));
  const batches = [];
  let cur = [], chars = 0;
  for (const f of files) {
    if (cur.length && (cur.length >= maxFiles || chars + (f.sizeBytes || 0) > maxChars)) {
      batches.push(cur); cur = []; chars = 0;
    }
    cur.push(f); chars += f.sizeBytes || 0;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

export function plan(m, start, { important = [], maxFiles = 40, maxChars = 60000 } = {}) {
  const listed = start.toScan === "all" ? m.files.map((f) => f.path) : start.toScan || [];  // "all": the whole manifest
  const want = new Map(listed.map((t) => (typeof t === "string" ? [t, "listed"] : [t.path, t.reason])));
  const res = important.map((p) => (/[*?]/.test(p) ? patternToRegex(p) : new RegExp("^" + p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\/?$/, "(/|$)"))));
  const files = m.files.filter((f) => want.has(f.path)).map((f) => ({ ...f, reason: want.get(f.path), rank: rank(f, res) }));
  const missing = [...want.keys()].filter((p) => !m.files.some((f) => f.path === p));
  files.sort((a, b) => a.rank - b.rank || dirname(a.path).localeCompare(dirname(b.path)) || a.path.localeCompare(b.path));
  const batches = [];
  let cur = [], chars = 0;
  for (const f of files) {
    const size = f.sizeBytes || 0;
    const groupBreak = cur.length && cur[cur.length - 1].rank !== f.rank && cur.length >= Math.min(20, maxFiles);
    if (cur.length && (cur.length >= maxFiles || chars + size > maxChars || groupBreak)) {
      batches.push(cur); cur = []; chars = 0;
    }
    cur.push(f); chars += size;
  }
  if (cur.length) batches.push(cur);
  return { batches, missing };
}

const LABEL = ["important", "entry points", "services", "data and models", "configuration", "other", "tests"];

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const a = args(process.argv.slice(2));
  const [cmd, manifestPath, startPath] = a._;
  try {
    if (cmd === "start" && manifestPath) {
      const inputs = startInputs(load(manifestPath));
      const body = JSON.stringify(inputs);
      if (a.out && a.out !== true) {
        const file = resolve(a.out);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, body);
        process.stdout.write(JSON.stringify({ file, size: Buffer.byteLength(body), files: inputs.manifest.length }) + "\n");
      } else {
        process.stdout.write(body + "\n");
      }
    } else if (cmd === "plan" && manifestPath && startPath) {
      const m = load(manifestPath), s = load(startPath);
      const { batches, missing } = plan(m, s, { important: a.important, maxFiles: Number(a["max-files"]) || 40,
                                                 maxChars: Number(a["max-chars"]) || 60000 });
      const rules = new Map((m.checkRules || []).map((r) => [r.id, { title: r.title, ask: r.ask }]));
      const dir = resolve(a["out-dir"] || join(dirname(resolve(manifestPath)), "batches"));
      mkdirSync(dir, { recursive: true });
      const summary = batches.map((b, i) => {
        const file = join(dir, `batch-${String(i + 1).padStart(3, "0")}.json`);
        writeFileSync(file, JSON.stringify({
          batch: i + 1, of: batches.length, scanId: s.scanId, headCommit: m.repo.headCommit,
          // hash, size and language are not in the batch: the server takes them from the start manifest
          files: b.map((f) => ({ path: f.path, lineCount: f.lineCount, reason: f.reason, symbols: f.symbols || [],
            triggers: f.triggers || [], configKeys: f.configKeys || [],
            logs: f.logs || [], swallowed: f.swallowed || [],
            checks: (f.checks || []).map((h) => ({ ...h, ...(rules.get(h.rule) || {}) })) })),
        }, null, 1) + "\n");
        return { batch: i + 1, file, files: b.length, chars: b.reduce((n, f) => n + (f.sizeBytes || 0), 0),
                 groups: [...new Set(b.map((f) => LABEL[f.rank]))] };
      });
      process.stdout.write(JSON.stringify({ scanId: s.scanId, toScan: s.toScan === "all" ? "all" : (s.toScan || []).length, batches: summary,
        notInManifest: missing }, null, 2) + "\n");
    } else if (cmd === "logs" && manifestPath) {
      const m = load(manifestPath);
      const batches = planLogs(m, { maxFiles: Number(a["max-files"]) || 40, maxChars: Number(a["max-chars"]) || 60000,
                                    includeTests: !!a["include-tests"] });
      const dir = resolve(a["out-dir"] || join(dirname(resolve(manifestPath)), "logs"));
      mkdirSync(dir, { recursive: true });
      const summary = batches.map((b, i) => {
        const file = join(dir, `logs-${String(i + 1).padStart(3, "0")}.json`);
        writeFileSync(file, JSON.stringify({
          batch: i + 1, of: batches.length, headCommit: m.repo.headCommit,
          files: b.map((f) => ({ path: f.path, contentHash: f.contentHash, language: f.language, lineCount: f.lineCount,
            symbols: f.symbols || [], logs: f.logs || [], swallowed: f.swallowed || [] })),
        }, null, 1) + "\n");
        return { batch: i + 1, file, files: b.length, calls: b.reduce((n, f) => n + (f.logs || []).length, 0),
                 swallowed: b.reduce((n, f) => n + (f.swallowed || []).length, 0) };
      });
      process.stdout.write(JSON.stringify({ files: batches.reduce((n, b) => n + b.length, 0), batches: summary }, null, 2) + "\n");
    } else {
      process.stderr.write("usage: plan_batches.mjs start <manifest.json> --out <start-inputs.json> | plan <manifest.json> <start-result.json> [--important p]... [--out-dir d] | logs <manifest.json> [--out-dir d]\n");
      process.exit(2);
    }
  } catch (e) {
    process.stderr.write(String(e && e.message || e) + "\n");
    process.exit(1);
  }
}
