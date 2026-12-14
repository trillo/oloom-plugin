// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs, camel } from "../skills/code-knowledge/scripts/args.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "../skills/code-knowledge/scripts");
const SPEC = { "--only": "list", "--out": "value", "--log-receiver": "list", "--no-logs": "flag" };

test("flags, lists and a config file combine", () => {
  const dir = mkdtempSync(join(tmpdir(), "args-"));
  const cfg = join(dir, "c.json");
  writeFileSync(cfg, JSON.stringify({ only: ["a.java", "b.java"], logReceiver: ["log"], noLogs: true, out: "f.json" }));
  const { opts, positionals, errors } = parseArgs(["repo", "--config", cfg, "--only", "c.java", "--out", "g.json"], SPEC);
  assert.deepEqual(errors, []);
  assert.deepEqual(positionals, ["repo"]);
  assert.deepEqual(opts.only, ["a.java", "b.java", "c.java"]);
  assert.equal(opts.out, "g.json", "the command line overrides a value from the file");
  assert.equal(opts.noLogs, true);
  assert.equal(camel("--log-receiver"), "logReceiver");
});

test("unknown flags, empty or missing values, stray arguments and unknown config keys are refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "args-"));
  const cfg = join(dir, "c.json");
  writeFileSync(cfg, JSON.stringify({ onlyy: ["a"], only: [""] }));
  const { errors } = parseArgs(["repo", "--olny", "x", "--only", "", "--out", "--no-logs", "extra", "--config", cfg], SPEC);
  const text = errors.join("\n");
  assert.match(text, /unknown flag --olny/);
  assert.match(text, /--only has an empty value/);
  assert.match(text, /--out needs a value/);
  assert.match(text, /unexpected arguments "x" "extra"/);
  assert.match(text, /unknown key "onlyy"/);
  assert.match(text, /"only" must be a list of non-empty strings/);
});

test("prepass reports requested vs written and stops when --only matches nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "args-repo-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/A.java"), "class A {}\n");
  writeFileSync(join(root, "src/B.java"), "class B {}\n");
  const out = join(root, "..", "m-" + Date.now() + ".json");
  const cfg = join(root, "..", "c-" + Date.now() + ".json");
  writeFileSync(cfg, JSON.stringify({ only: ["src/A.java", "src/Gone.java"], out }));
  const ok = spawnSync(process.execPath, [join(SCRIPTS, "prepass.mjs"), root, "--config", cfg], { encoding: "utf-8" });
  assert.equal(ok.status, 0, ok.stderr);
  const sum = JSON.parse(ok.stdout);
  assert.equal(sum.requested.only, 2);
  assert.equal(sum.written, 1);
  assert.deepEqual(sum.unmatchedOnly, ["src/Gone.java"]);
  const none = spawnSync(process.execPath, [join(SCRIPTS, "prepass.mjs"), root, "--only", "src/Gone.java", "--out", out], { encoding: "utf-8" });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /none is a file of the scan/);
  const bad = spawnSync(process.execPath, [join(SCRIPTS, "prepass.mjs"), root, "--log-reciever", "log"], { encoding: "utf-8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown flag --log-reciever/);
});
