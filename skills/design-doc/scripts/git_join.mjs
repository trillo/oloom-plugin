#!/usr/bin/env node
// git_join.mjs - join a Sidecar subject's episodes to git: the commits behind each episode.
// Node 18+, zero dependencies (node:* only).
//
// Input: a saved getTopic response (the JSON the MCP tool returned) for one subject. For each
// episode, commits are the hashes it names plus `git log --since=<start> --until=<end + slack>
// -- <its files>` per repo; repos are folders under --workspace. Shared journal files are ignored.
// Usage: node git_join.mjs topic.json [--workspace ~/workspace] [--slack-min 60]
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { homedir } from "node:os";

const SHARED = ["issues.md", "rules.md", "workflow.md", "MEMORY.md", "CLAUDE.md"];

function expand(p) {
  return p.startsWith("~") ? join(homedir(), p.slice(1)) : p;
}

function git(repo, args) {
  try {
    return execFileSync("git", ["-C", repo, ...args], { encoding: "utf-8" });
  } catch {
    return "";
  }
}

function topicOf(doc) {
  while (doc && typeof doc === "object" && !("episodes" in doc)) {
    doc = doc.result || doc.data;
  }
  return doc;
}

// UTC "YYYY-MM-DD HH:MM" for the headers.
function fmt(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} `
       + `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function parseArgs(argv) {
  const args = { workspace: dirname(process.cwd()), slackMin: 60, topic: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--workspace") args.workspace = argv[++i];
    else if (argv[i] === "--slack-min") args.slackMin = parseInt(argv[++i], 10);
    else if (!args.topic) args.topic = argv[i];
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.topic) { console.error("usage: git_join.mjs topic.json [--workspace ~/ws] [--slack-min 60]"); process.exit(2); }
  const ws = expand(args.workspace);
  const topic = topicOf(JSON.parse(readFileSync(args.topic, "utf-8")));
  console.log(`# ${topic.label}`);
  for (const e of topic.episodes) {
    const byRepo = new Map();
    for (const f of e.files || []) {
      const repo = f.repo || f.path.split("/", 1)[0];
      const rel = f.path.startsWith(repo + "/") ? f.path.slice(repo.length + 1) : f.path;
      if (existsSync(join(ws, repo, ".git")) && !SHARED.some((s) => rel.endsWith(s))) {
        if (!byRepo.has(repo)) byRepo.set(repo, []);
        byRepo.get(repo).push(rel);
      }
    }
    const since = new Date(e.startMs - 5 * 60000);
    const until = new Date(e.endMs + args.slackMin * 60000);
    console.log(`\n## ${e.area || e.subject} (${fmt(since)} → ${fmt(until)})`);
    const seen = new Set();
    for (const [repo, rels] of byRepo) {
      const out = git(join(ws, repo), ["log", "--since=" + since.toISOString(),
        "--until=" + until.toISOString(), "--format=%h %ad %s", "--date=short", "--", ...rels]);
      for (const line of out.trim().split("\n").filter(Boolean)) {
        seen.add(line.split(/\s+/)[0]);
        console.log(`- ${repo} ${line}`);
      }
    }
    const named = ((e.commits || {}).hashes || []).filter((h) => !seen.has(h));
    if (named.length) console.log("- named in the record (find the repo with `git show`): " + named.join(", "));
    if (byRepo.size === 0 && named.length === 0) console.log("- no files or commits recorded: search the episode's executions");
  }
}

main();
