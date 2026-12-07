#!/usr/bin/env node
// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
// log_report.mjs - the codebase-wide view of its log calls, from a prepass.mjs manifest. Node 18+, zero dependencies.
//
// Usage: log_report.mjs <manifest.json> [--include-tests] [--sample 10]
// Prints JSON: counts by how calls are made (logger, wrapper, audit), level and message form; calls inside error
// handlers; swallowed errors; and the candidates the logging pass judges across files, each with a few sites:
//   inconsistent  - the same message logged at more than one level;
//   repeated      - the same message at many sites (often one event worded once and copied, or noise);
//   lowInHandler  - calls at debug or info inside an error handler (a failure logged too quietly?);
//   noContext     - error and warn calls with no argument (nothing to trace the failure by?);
//   sensitiveArgs - arguments whose expression names a credential or personal value (never values: the
//                   manifest holds expressions only);
//   objectArgs    - arguments that are a whole request, entity, map or payload (or one serialized whole): the
//                   line logs every field the object has, sensitive ones included;
//   byFolder      - calls, error calls and swallowed errors per folder, to find the quiet and the noisy parts.
// Candidates are leads for a reader, not findings.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const TEST = /(^|\/)(test|tests|__tests__|spec|specs)\/|(Test|Tests|Spec|IT)\.\w+$|[._-](test|spec)\.\w+$/;
const SENSITIVE_WORDS = new Set(["password", "passwd", "pwd", "secret", "token", "credential", "credentials", "ssn",
  "cvv", "pin", "otp", "apikey"]);
const SENSITIVE_PAIRS = ["api key", "private key", "card number", "access key", "client secret"];

const OBJECT_WORDS = new Set(["request", "req", "body", "payload", "params", "user", "account", "customer", "record",
  "entity", "dto", "headers", "form", "session", "profile", "patient", "member", "order", "credentials", "claims",
  "principal", "map", "obj", "object", "row", "document", "message", "event", "data"]);
const SERIALIZE = /^(?:JSON\.stringify|json\.dumps|str|repr|String\.valueOf|Objects\.toString|gson\.toJson|mapper\.writeValueAsString|objectMapper\.writeValueAsString|util\.inspect)\s*\((.+)\)$/;

/** True when an argument is a whole object rather than a field of one: a bare name (or this.x / self.x) whose words
 * name a request, entity, map or payload, alone, serialized whole, or with .toString(). */
export function objectArg(expr) {
  let e = String(expr || "").replace(/\s+/g, "");
  const ser = e.match(SERIALIZE);
  if (ser) e = ser[1];
  e = e.replace(/\.toString\(\)$/, "").replace(/^(?:this|self)\./, "");
  if (!/^[A-Za-z_$][\w$]*$/.test(e)) return false;
  const words = e.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.length > 0 && OBJECT_WORDS.has(words[words.length - 1]);
}

/** True when an argument expression names a credential or personal value, judged by its identifier words. */
export function sensitiveArg(expr) {
  const words = String(expr || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/)
    .filter(Boolean);
  const text = " " + words.join(" ") + " ";
  return words.some((w) => SENSITIVE_WORDS.has(w)) || SENSITIVE_PAIRS.some((p) => text.includes(" " + p + " "));
}

function load(p) {
  let doc = JSON.parse(readFileSync(p, "utf-8"));
  while (doc && typeof doc === "object" && !("files" in doc) && (doc.result || doc.data)) doc = doc.result || doc.data;
  return doc;
}

function bump(o, k, n = 1) { o[k] = (o[k] || 0) + n; }

/** A message reduced to its words, so the same message written twice compares equal. */
export function norm(t) {
  return String(t || "").toLowerCase().replace(/\{\}|%[sdfvx]|\d+/g, "#").replace(/[^a-z#]+/g, " ").trim();
}

export function report(m, { includeTests = false, sample = 10 } = {}) {
  const files = (m.files || []).filter((f) => includeTests || !TEST.test(f.path));
  const out = { files: files.length, filesWithLogs: 0, calls: 0, byVia: {}, byLevel: {}, byForm: {}, inHandler: 0,
                swallowed: { total: 0, empty: 0, returns: 0 }, logging: m.logging || null };
  const msgs = new Map(), low = [], noCtx = [], sens = [], objs = [], folders = {};
  for (const f of files) {
    const logs = f.logs || [], sw = f.swallowed || [];
    if (logs.length) out.filesWithLogs++;
    const dir = dirname(f.path);
    const fo = folders[dir] || (folders[dir] = { folder: dir, calls: 0, errors: 0, swallowed: 0 });
    fo.swallowed += sw.length;
    out.swallowed.total += sw.length;
    out.swallowed.empty += sw.filter((s) => s.empty).length;
    out.swallowed.returns += sw.filter((s) => s.returns).length;
    for (const l of logs) {
      out.calls++; fo.calls++;
      bump(out.byVia, l.via); bump(out.byLevel, l.level); bump(out.byForm, l.form);
      if (l.level === "error") fo.errors++;
      const site = `${f.path}:${l.line}`;
      if (l.inHandler) {
        out.inHandler++;
        if (l.level === "debug" || l.level === "info") low.push(site);
      }
      if ((l.level === "error" || l.level === "warn") && !(l.args || []).length) noCtx.push(site);
      for (const a of l.args || []) {
        if (sensitiveArg(a)) sens.push({ site, arg: a });
        else if (objectArg(a)) objs.push({ site, arg: a });
      }
      const k = l.via === "audit" ? null : norm(l.template);
      if (k && k.replace(/[# ]/g, "").length >= 6) {
        const e = msgs.get(k) || { template: l.template, levels: {}, sites: [] };
        bump(e.levels, l.level); e.sites.push(site);
        msgs.set(k, e);
      }
    }
  }
  const few = (sites) => ({ count: sites.length, sites: sites.slice(0, sample) });
  const all = [...msgs.values()];
  out.inconsistent = all.filter((e) => Object.keys(e.levels).length > 1)
    .sort((a, b) => b.sites.length - a.sites.length).slice(0, 30)
    .map((e) => ({ template: e.template, levels: e.levels, ...few(e.sites) }));
  out.repeated = all.filter((e) => e.sites.length >= 5).sort((a, b) => b.sites.length - a.sites.length).slice(0, 30)
    .map((e) => ({ template: e.template, levels: e.levels, ...few(e.sites) }));
  out.lowInHandler = few(low);
  out.noContext = few(noCtx);
  out.sensitiveArgs = { count: sens.length, sites: sens.slice(0, sample * 3) };
  out.objectArgs = { count: objs.length, sites: objs.slice(0, sample * 3) };
  out.byFolder = Object.values(folders).filter((f) => f.calls || f.swallowed)
    .sort((a, b) => b.calls + b.swallowed - a.calls - a.swallowed).slice(0, 40);
  return out;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const argv = process.argv.slice(2);
  const path = argv.find((a) => !a.startsWith("--"));
  if (!path) {
    process.stderr.write("usage: log_report.mjs <manifest.json> [--include-tests] [--sample 10]\n");
    process.exit(2);
  }
  const i = argv.indexOf("--sample");
  try {
    process.stdout.write(JSON.stringify(report(load(path), { includeTests: argv.includes("--include-tests"),
      sample: i >= 0 ? Number(argv[i + 1]) || 10 : 10 }), null, 2) + "\n");
  } catch (e) {
    process.stderr.write(String((e && e.message) || e) + "\n");
    process.exit(1);
  }
}
