import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bundle, guessType } from "../skills/code-knowledge/scripts/docs_bundle.mjs";

test("docs_bundle packs documents with origin and skips near-empty ones", () => {
  const dir = mkdtempSync(join(tmpdir(), "docs-"));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", "git@github.com:acme/shop.git"]);
  writeFileSync(join(dir, "README.md"), "# Shop\n" + "What it does. ".repeat(30));
  writeFileSync(join(dir, "tiny.md"), "# x");
  execFileSync("git", ["-C", dir, "add", "."]);
  execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "c"]);
  const { documents, skipped } = bundle([{ codebase: "shop", file: join(dir, "README.md") },
                                         { codebase: "shop", file: join(dir, "tiny.md") }]);
  assert.equal(documents.length, 1);
  const d = documents[0];
  assert.equal(d.title, "shop README");
  assert.equal(d.type, "Readme");
  assert.equal(d.source, "shop/README.md");
  assert.equal(d.origin.path, "README.md");
  assert.match(d.origin.repo, /github\.com\/acme\/shop/);
  assert.equal(skipped[0].reason, "near-empty (under 200 bytes)");
  assert.equal(guessType("architecture-overview"), "Design");
  assert.equal(guessType("CLAUDE"), "Guide");
});
