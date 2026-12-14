// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
// args.mjs - strict command-line parsing shared by the code-knowledge scripts. Node 18+, zero dependencies.
//
// A spec names each flag: { "--only": "list", "--out": "value", "--no-logs": "flag" }. Lists repeat. Anything else
// that starts with "--" is refused, as are a missing or empty value, a value that is itself a flag, and more
// positional arguments than the script takes (a shell that split a quoted value shows up this way).
//
// --config <file.json> gives the same settings as JSON, keyed by the flag's name in camelCase without the dashes
// ("--log-receiver" -> "logReceiver", "--no-logs" -> "noLogs"): a list as an array of strings, a value as a string,
// a flag as true. Values on the command line are added to (lists) or override (values) the file's. Unknown keys are
// refused. Long lists (--only, --log-receiver) belong in the file: no quoting, no word splitting.

import { readFileSync } from "node:fs";

export const camel = (flag) => flag.replace(/^--/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase());

export function parseArgs(argv, spec, { positionals: maxPos = 1 } = {}) {
  const byKey = new Map(Object.keys(spec).map((f) => [camel(f), f]));
  const opts = {}, positionals = [], errors = [];
  for (const [flag, kind] of Object.entries(spec)) opts[camel(flag)] = kind === "list" ? [] : kind === "flag" ? false : null;
  const fromFile = {};
  const set = (flag, v, into) => {
    const k = camel(flag), kind = spec[flag];
    if (kind === "list") (into[k] ||= []).push(v);
    else into[k] = v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--config") {
      const file = argv[++i];
      if (!file || file.startsWith("--")) { errors.push("--config needs a JSON file"); continue; }
      let cfg;
      try { cfg = JSON.parse(readFileSync(file, "utf-8")); } catch (e) { errors.push(`--config ${file}: ${e.message}`); continue; }
      if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) { errors.push(`--config ${file}: expected a JSON object`); continue; }
      for (const [k, v] of Object.entries(cfg)) {
        const flag = byKey.get(k);
        if (!flag) { errors.push(`--config ${file}: unknown key "${k}" (known: ${[...byKey.keys()].join(", ")})`); continue; }
        const kind = spec[flag];
        if (kind === "list") {
          const items = Array.isArray(v) ? v : [v];
          if (!items.every((x) => typeof x === "string" && x.trim())) { errors.push(`--config ${file}: "${k}" must be a list of non-empty strings`); continue; }
          (fromFile[k] ||= []).push(...items);
        } else if (kind === "flag") {
          if (typeof v !== "boolean") { errors.push(`--config ${file}: "${k}" must be true or false`); continue; }
          fromFile[k] = v;
        } else {
          if (typeof v !== "string" || !v.trim()) { errors.push(`--config ${file}: "${k}" must be a non-empty string`); continue; }
          fromFile[k] = v;
        }
      }
      continue;
    }
    if (a.startsWith("--")) {
      const kind = spec[a];
      if (!kind) { errors.push(`unknown flag ${a} (known: --config, ${Object.keys(spec).join(", ")})`); continue; }
      if (kind === "flag") { opts[camel(a)] = true; continue; }
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) { errors.push(`${a} needs a value`); continue; }
      i++;
      if (!v.trim()) { errors.push(`${a} has an empty value (a variable that was not set?)`); continue; }
      set(a, v, opts);
      continue;
    }
    positionals.push(a);
  }
  if (positionals.length > maxPos) {
    errors.push(`unexpected argument${positionals.length - maxPos > 1 ? "s" : ""} ${positionals.slice(maxPos).map((p) => JSON.stringify(p)).join(" ")}: `
      + "a list value split by the shell? Repeat the flag per value, or put the list in --config");
  }
  for (const [k, v] of Object.entries(fromFile)) {
    const flag = byKey.get(k);
    if (spec[flag] === "list") opts[k] = [...v, ...opts[k]];
    else if (opts[k] === null || opts[k] === false) opts[k] = v;
  }
  return { opts, positionals, errors };
}

// The --only entries that match none of the paths written (exact path or pattern).
export function unmatchedOnly(only, paths, toRegex) {
  const set = new Set(paths);
  return only.filter((p) => {
    if (set.has(p)) return false;
    const re = toRegex ? toRegex(p) : null;
    return !(re && paths.some((x) => re.test(x)));
  });
}
