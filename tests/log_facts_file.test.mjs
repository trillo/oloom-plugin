import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLogFacts } from "../skills/code-knowledge/scripts/log_facts_file.mjs";

const PREPASS = { files: [
  { path: "a/A.java", contentHash: "h1", logs: [{ line: 3, via: "logger", level: "info", template: "x", form: "literal",
    args: [], inHandler: false, receiver: "log", method: "info", symbol: "A.run", endLine: 3, offset: 40 }],
    swallowed: [{ line: 9, kind: "catch", empty: true, returns: false, symbol: "A.run" }] },
  { path: "a/B.java", contentHash: "h2" },
] };

test("joins the pre-pass calls with the judgments in saveCodeLogFacts' shape", () => {
  const j = { "a/A.java": [{ symbol: "A.run", logs: [{ line: 3, onBranch: "failure" }] }], "a/Gone.java": [] };
  const { files, calls, missing } = buildLogFacts(PREPASS, j);
  assert.deepEqual(files.map((f) => f.path), ["a/A.java"]);
  assert.equal(calls, 1);
  assert.deepEqual(missing, ["a/Gone.java"]);
  assert.equal(files[0].logs[0].offset, undefined, "fields the server doesn't take are dropped");
  assert.deepEqual(files[0].symbols, j["a/A.java"]);
  assert.equal(files[0].swallowed[0].kind, "catch");
});

test("--only lists files without calls too, and without judgments takes every file", () => {
  assert.deepEqual(buildLogFacts(PREPASS, {}, ["a/B.java"]).files, [{ path: "a/B.java", contentHash: "h2", logs: [], swallowed: [] }]);
  assert.equal(buildLogFacts(PREPASS).files.length, 2);
});
