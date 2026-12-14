// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
// log_facts_file.mjs - build the file a logging pass uploads instead of sending log facts inline (no AI).
// Node 18+, zero dependencies.
//
// It joins the pre-pass's log calls and swallowed errors (prepass.mjs output) with the agent's judgments per
// symbol, in the shape saveCodeLogFacts takes for `files`, so large files never pass through the conversation:
//
//   node log_facts_file.mjs <prepass.json> [--judgments judgments.json] [--only path]... --out upload.json
//
// judgments.json: { "<path>": [{ symbol, logs: [{ line, onBranch?, event?, sensitive?, level?, via?, receiver?,
// method?, message? }] }] }. Files: the --only paths, else every file with judgments, else every file of the
// pre-pass. A file with no log calls is still listed, so the server records that it has none.
// Prints { out, requested, files, calls, bytes, sha256, missing } (requested: --only paths given; missing: --only or
// judgment paths not in the pre-pass). --config settings.json takes { "only": [...], "judgments": "...", "out": "..." }
// (args.mjs); an unknown flag, an empty value, a stray argument or an --only list matching nothing stops it.

import { parseArgs } from "./args.mjs";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const CALL_KEYS = ["line", "via", "level", "form", "template", "args", "inHandler", "receiver", "method", "symbol"];
const SWALLOWED_KEYS = ["line", "kind", "empty", "returns", "symbol"];

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));

export function buildLogFacts(prepass, judgments = {}, only = []) {
  const byPath = new Map((prepass.files || []).map((f) => [f.path, f]));
  const want = only.length ? only : Object.keys(judgments).length ? Object.keys(judgments) : [...byPath.keys()];
  const files = [], missing = [];
  let calls = 0;
  for (const path of [...new Set(want)]) {
    const f = byPath.get(path);
    if (!f) { missing.push(path); continue; }
    const logs = (f.logs || []).map((l) => pick(l, CALL_KEYS));
    calls += logs.length;
    const row = { path, contentHash: f.contentHash, logs, swallowed: (f.swallowed || []).map((w) => pick(w, SWALLOWED_KEYS)) };
    if (Array.isArray(judgments[path]) && judgments[path].length) row.symbols = judgments[path];
    files.push(row);
  }
  for (const path of Object.keys(judgments)) if (!byPath.has(path) && !missing.includes(path)) missing.push(path);
  return { files, calls, missing };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const { opts: a, positionals, errors } = parseArgs(process.argv.slice(2),
    { "--judgments": "value", "--only": "list", "--out": "value" });
  const input = positionals[0] || null, judg = a.judgments, out = a.out, only = a.only;
  if (!input) errors.push("the pre-pass file is missing");
  if (!out) errors.push("--out is required");
  if (errors.length) {
    process.stderr.write(errors.map((e) => "error: " + e).join("\n") + "\n"
      + "usage: log_facts_file.mjs <prepass.json> [--config settings.json] [--judgments judgments.json] [--only path]... --out upload.json\n");
    process.exit(2);
  }
  try {
    const prepass = JSON.parse(readFileSync(input, "utf-8"));
    const judgments = judg ? JSON.parse(readFileSync(judg, "utf-8")) : {};
    const { files, calls, missing } = buildLogFacts(prepass, judgments, only);
    if (only.length && !files.length) {
      process.stderr.write(`error: --only named ${only.length} path(s) and none is in the pre-pass: ${missing.slice(0, 10).join(", ")}\n`);
      process.exit(1);
    }
    const text = JSON.stringify({ files }) + "\n";
    writeFileSync(out, text);
    process.stdout.write(JSON.stringify({ out: resolve(out), requested: only.length || null, files: files.length, calls, bytes: Buffer.byteLength(text),
      sha256: createHash("sha256").update(text).digest("hex"), missing }, null, 2) + "\n");
  } catch (e) {
    process.stderr.write(String(e && e.message || e) + "\n");
    process.exit(1);
  }
}
