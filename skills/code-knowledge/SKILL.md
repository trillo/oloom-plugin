---
name: code-knowledge
description: Build, update and use an application's code knowledge base in Oloom — a structured, evolving inventory of its source code (files, symbols, triggers, data, conventions), owned by the user's organization. Use when the user asks to set up, bootstrap, build, scan or update the knowledge base for an application or its repositories, or says "bootstrap is ready"; and, when the repository you are working in has a knowledge base, before searching files to find where something is done.
---

# Code knowledge

## Using the knowledge base while coding

If the repository has a knowledge base (its name is in `~/.oloom/<organization>/<application>.json`,
or the user named it), **check it before searching files**:

- `getCodeContext({ application, task, budgetTokens: 1500, paths? })`: one call with the task in plain
  words; it returns the files and symbols that matter with line ranges and signatures, the conventions
  that apply, and configuration keys that may already exist. Then read only those lines.
- `findCodeKnowledge({ application, query, ... })` for a narrower lookup (by name, meaning or words;
  filters: codebase, tag, kind, triggerType, hazard). `getCodeFile` for one file's full record,
  including what references it.
- Before relying on an answer for a file you have locally, `checkCodeFreshness({ application, codebase,
  files: [{ path, contentHash }] })` (`git hash-object <file>`): read the file itself when it says
  `stale` or `missing`.
- Follow the conventions it returns; a `(proposed)` one is a likely rule, not yet confirmed.

## Building and updating it

This session's id is `${CLAUDE_SESSION_ID}`. Pass it as `sessionId` wherever the procedure asks for it
(`saveDocument`, `startCodeScan`): it links the documents and scan runs to this session's work record.

The procedure for this skill lives in Oloom as the system skill `code-inventory`. Fetch it with
`getSkill({ name: "code-inventory", agentId })` and follow it exactly. Resolve `agentId` the way the
`dynamic-skills` skill does — this session's coding agent. If the call fails (not signed in, or the
`oloom` MCP server isn't connected), say so and stop; don't improvise the procedure.

Scripts for this skill are local, in `scripts/` next to this file. Run them with `node`:
- `bootstrap.mjs`: reads and checks `oloom_boot/oloom_bootstrap.md` (codebases are local folders,
  including an application's folder inside a monorepo), writes the machine state in `~/.oloom/`;
- `prepass.mjs`: the mechanical pre-pass of a scan (no AI): the files to scan after the exclusion
  layers, content hashes, uncommitted flags, languages, regex symbols, framework-detected triggers and
  configuration keys, the repository's URL, branch and HEAD, and renames since a commit;
- `plan_batches.mjs`: the startCodeScan inputs from a manifest, and the ordered batches to read.
