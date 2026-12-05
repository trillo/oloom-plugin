---
name: code-knowledge
description: Build, update and use an application's code knowledge base in Oloom — how the application runs (deployables, request pipelines, connections), its data model, and an evolving inventory of its source code (files, methods, entry points, data lineage, conventions) and the flow of each entry point to its data, owned by the user's organization. Use when the user asks to set up, bootstrap, build, scan, clean up, trace the flows of or update the knowledge base for an application or its repositories, or says "Boot file for application <name> is ready", "bootstrap is ready" or "boot reviewed"; and, when the repository you are working in has a knowledge base, before searching files to find where something is done.
---

# Code knowledge

## Using the knowledge base while coding

If the repository has a knowledge base (its name is in `~/.oloom/<organization>/<application>.json`,
or the user named it), **check it before searching files**:

- `getCodeKnowledge({ application, target, fields? })`: one file (`{ path, codebase }`), one symbol
  (`{ symbol, codebase }`) or a search (`{ query }`). Defaults are small: a file's summary, kind, group and
  symbols with line ranges; ask for more `fields` (facts, callers, data, chain, issues, ...) only when the
  task needs them. `describeCodeKnowledge()` lists the fields with their size and when each helps.
- `getCodeContext({ application, task, budgetTokens: 1500 })`: the files, symbols, conventions and
  configuration keys for a task described in plain words.
- `getCodeStructure({ application, route, codebase })`: the middleware in front of an entry point
  (authentication, identity, tenant setup), with exposure.
- `getDataLineage({ application, entity, attribute })`: the code and entry points that read, write or
  delete a piece of data. `getCodeDataModel({ application })` for stores and entities.
- Before relying on an answer for a file you have locally, `checkCodeFreshness({ application, codebase,
  files: [{ path, contentHash }] })` (`git hash-object <file>`): read the file itself when it says
  `stale` or `missing`.
- **Metadata points; source explains.** Read the source by the line range when the knowledge doesn't
  answer. Skip the knowledge base for a small edit in a file you already have open, or when the user
  names the file and symbol.
- Follow the conventions it returns; a `(proposed)` one is a likely rule, not yet confirmed.

## Building and updating it

This session's id is `${CLAUDE_SESSION_ID}`. Pass it as `sessionId` wherever a procedure asks for it
(`saveDocument`, `startCodePass`, `startCodeScan`): it links documents and runs to this session's work record.

The procedures live in Oloom as system skills. Fetch the one for the step with
`getSkill({ name, agentId })` and follow it exactly. Resolve `agentId` the way the `dynamic-skills` skill
does — this session's coding agent. If the call fails (not signed in, or the `oloom` MCP server isn't
connected), say so and stop; don't improvise the procedure.

| The user says | Skill |
|---|---|
| "set up the knowledge base for <application>", "Boot file for application <name> is ready", "bootstrap is ready", "boot reviewed" | `code-boot` |
| "run the census", "map the structure", after boot | `code-structure` (Census, then Structure with a short interview) |
| "build the data model", after Structure | `code-data-model` |
| "scan <application>" / "scan <codebase>", "continue the scan", "rescan these files", after Data model | `code-inventory` |
| "clean up the knowledge base", at the end of a pass | `code-cleanup` |
| "trace the flows", "follow the entry points", "trace this thread", after Inventory | `code-flows` (each entry point through the code to its data: who can call it, who it acts as, decision points, issues at the fix location) |

`getCodeScanStatus({ application })` shows which passes have run (`passes`), the open questions and the
budget; when the user just says "build the knowledge base", start at the first pass that hasn't run.

Scripts for these skills are local, in `scripts/` next to this file. Run them with `node`:
- `bootstrap.mjs`: reads and checks `oloom_boot/oloom_bootstrap.md` (starting points and the folders the
  agent found, as local folders, including an application's folder inside a monorepo), writes the
  machine state in `~/.oloom/`;
- `census.mjs`: the census of all codebases (no AI): build graph, main programs and run commands,
  outbound connections, framework markers (middleware, registrations and order, routes, schedules,
  configuration keys), schema candidates and an unclassified list. Framework patterns are data, in
  `packs/*.json`; a local pack in `oloom_boot/packs/` adds or overrides one;
- `prepass.mjs`: the mechanical pre-pass of an inventory scan (no AI): the files to scan after the
  exclusion layers, content hashes, uncommitted flags, languages, regex symbols, framework-detected
  triggers and configuration keys, the repository's URL, branch and HEAD, renames since a commit, and the
  security checklist hits (`checks.mjs`: core rules plus the knowledge base's own, `--rules`);
- `checks.mjs`: the security checklist: line patterns for code that needs a security answer (outbound URLs,
  file paths, redirects, raw HTML, commands, deserializers, identity from the request, scope bypasses, guard
  defaults, token issue and lifecycle, weak random and crypto, secrets, logging of sensitive values);
- `plan_batches.mjs`: the startCodeScan inputs from a manifest, and the ordered batches to read.
