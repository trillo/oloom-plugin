#!/usr/bin/env node
// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
// docs_bundle.mjs - pack a knowledge base's repository documents (README, design notes, guides) into one JSON file
// for importKbDocuments, so they are imported in one call instead of being typed into a saveDocument each.
// Node 18+, zero dependencies.
//
// Usage: docs_bundle.mjs --out <bundle.json> <codebase>=<file> [<codebase>=<file>]... [--list <list.json>]
//   <file>: a .md or .txt file inside the codebase's local clone.
//   --list: a JSON array of { codebase, file, title?, type?, description? } (for many files, or to set titles).
// Each document gets: a title (given, else "<codebase> <file name>"), a type guessed from the name (Readme, Guide,
// Design, Plan, Runbook, Spec, else Reference), source "<codebase>/<path in repo>" and origin { repo, path, commit }
// from git, so a later import of the same file makes a new version of the same document.
// Files under 200 bytes are skipped (they say nothing). Prints JSON: { out, documents, bytes, skipped: [...] }.
import { readFileSync, writeFileSync, statSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, extname, relative, resolve } from "node:path";
import { normalizeRepoUrl } from "./bootstrap.mjs";

const MIN_BYTES = 200;
const MAX_DOCS = 100;

export function guessType(name) {
  const n = name.toLowerCase();
  if (/^readme/.test(n)) return "Readme";
  if (/^(claude|agents|contributing|development|setup|getting[-_ ]started)/.test(n)) return "Guide";
  if (/runbook|playbook|operations/.test(n)) return "Runbook";
  if (/design|architecture|adr/.test(n)) return "Design";
  if (/plan|roadmap/.test(n)) return "Plan";
  if (/spec|api/.test(n)) return "Spec";
  return "Reference";
}

function git(dir, args) {
  try {
    return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

export function documentFor({ codebase, file, title, type, description }) {
  const abs = realpathSync(resolve(file));  // git reports the real path (macOS /var is /private/var)
  const size = statSync(abs).size;
  if (size < MIN_BYTES) return { skipped: { file, reason: "near-empty (under 200 bytes)" } };
  if (![".md", ".markdown", ".txt"].includes(extname(abs).toLowerCase())) {
    return { skipped: { file, reason: "not markdown or text" } };
  }
  const dir = dirname(abs);
  const top = git(dir, ["rev-parse", "--show-toplevel"]) && realpathSync(git(dir, ["rev-parse", "--show-toplevel"]));
  const inRepo = top ? relative(top, abs).split("\\").join("/") : basename(abs);
  const name = basename(abs).replace(/\.(md|markdown|txt)$/i, "");
  const doc = {
    title: title || `${codebase} ${name}`,
    type: type || guessType(name),
    content: readFileSync(abs, "utf8"),
    source: `${codebase}/${inRepo}`,
  };
  if (description) doc.description = description;
  const repo = top ? normalizeRepoUrl(git(top, ["remote", "get-url", "origin"])) : "";
  const commit = top ? git(top, ["rev-parse", "HEAD"]) : "";
  if (repo && commit) doc.origin = { repo, path: inRepo, commit };
  return { doc };
}

export function bundle(items) {
  const documents = [], skipped = [];
  for (const it of items) {
    if (!it.codebase || !it.file) {
      skipped.push({ file: it.file || "?", reason: "needs codebase and file" });
      continue;
    }
    try {
      const r = documentFor(it);
      if (r.doc) documents.push(r.doc);
      else skipped.push(r.skipped);
    } catch (e) {
      skipped.push({ file: it.file, reason: String(e.message || e).slice(0, 200) });
    }
  }
  return { documents, skipped };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const argv = process.argv.slice(2);
  let out = "", items = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") out = argv[++i] || "";
    else if (a === "--list") items = items.concat(JSON.parse(readFileSync(argv[++i], "utf8")));
    else if (a.startsWith("--")) {
      process.stderr.write(`unknown flag ${a}\n`);
      process.exit(2);
    } else {
      const k = a.indexOf("=");
      if (k < 1) {
        process.stderr.write(`expected <codebase>=<file>, got ${a}\n`);
        process.exit(2);
      }
      items.push({ codebase: a.slice(0, k), file: a.slice(k + 1) });
    }
  }
  if (!out || !items.length) {
    process.stderr.write("usage: docs_bundle.mjs --out <bundle.json> <codebase>=<file>... [--list <list.json>]\n");
    process.exit(2);
  }
  const { documents, skipped } = bundle(items);
  if (documents.length > MAX_DOCS) {
    process.stderr.write(`${documents.length} documents: at most ${MAX_DOCS} per import; split the list\n`);
    process.exit(1);
  }
  const text = JSON.stringify({ documents });
  writeFileSync(out, text);
  process.stdout.write(JSON.stringify({ out, documents: documents.length, bytes: Buffer.byteLength(text),
    requested: items.length, skipped }) + "\n");
}
