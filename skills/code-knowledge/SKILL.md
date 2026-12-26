---
name: code-knowledge
description: Build, update and use an application's code knowledge base in Oloom — how the application runs (deployables, request pipelines, connections), its data model, and an evolving inventory of its source code (files, methods, entry points, data lineage, conventions) and the flow of each entry point to its data, owned by the user's organization. Use when the user asks to set up, bootstrap, build, scan, clean up, trace the flows of, map the access control of or update the knowledge base for an application or its repositories, or says "draft the boot file for <name>", "Boot file for application <name> is ready", "bootstrap is ready" or "boot reviewed"; and, when the repository you are working in has a knowledge base, before searching files to find where something is done.
---

*© 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.*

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
- Any other question about the application (what a change touches, how to build an integration, how a process
  works and how to redesign it): `describeCodeKnowledge({ part: "overview" })` says what the knowledge base holds,
  how far to trust each record, how they link and which tool reads each. Work the steps out with the person.
- `getCodeStructure({ application, route, codebase, part: "chain" })`: the middleware in front of an entry point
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
`getSkill({ name, agentId, sessionId: "${CLAUDE_SESSION_ID}", application })` and follow it exactly. Always pass
the knowledge base (`application`): the procedure then comes with the section for its kind (a web app, for
example). Before the knowledge base exists (drafting a boot file), pass `kind` from the boot file's Kind line
instead (`server`, `web-app` or `mobile-app`). Resolve `agentId` the way the `dynamic-skills` skill
does — this session's coding agent; with no agent, leave it out: the whole build works without one. Not sure which skill? Fetch `cheatsheet` the same way. If the call fails (not signed in, or the `oloom` MCP server isn't
connected), say so and stop; don't improvise the procedure. When `startCodePass` or `startCodeScan` returns
`skillUpdate`, the skill changed since you fetched it: fetch it again with `getSkill({ name, minVersion: served, ... })`
and follow the new version from there (a 409 means the deploy is still rolling out: wait a minute and retry).
**Local work files** go in `oloom_boot/work/<kb>/`, where `<kb>` is the knowledge base's name in lowercase with
hyphens (`aos-3`), so two knowledge bases built over the same repositories in one folder never overwrite each
other's manifests, batches or reports. The skills write `<kb>` in their paths for it.

A long build session gets expensive per turn. Before a one-off follow-up (a diagram, one question, a document),
check `getSessions({ agentId, sessionId: "${CLAUDE_SESSION_ID}" })` (skip this check with no agent): when the session shows `freshSessionAdvised`
(its recent turns cost $1 or more each), suggest doing the follow-up in a fresh session or a helper, with its
`recentCostPerTurn`, and keep the long session for the pass in progress. Fetch a skill once per session with `sessionId`: that read is its core, and the parts needed only at some
point (the per-file or per-trace detail, rescans, errors) are listed at its end under "Sections on request"; fetch
one when you reach it with `getSkill({ name, application, sessionId, section: "<start of the heading>" })`. The
same call re-reads any part later (`outline: true` lists the headings with their sizes; `full: true` returns the
whole skill). Give a helper the sections its work needs, not the whole skill.

| The user says | Skill |
|---|---|
| "draft the boot file for <name>", "set up the knowledge base for <application>", "Boot file for application <name> is ready", "bootstrap is ready", "boot reviewed", "save it" (after a boot file draft) | `code-boot` |
| "run the census", "map the structure", after boot | `code-structure` (Census, then Structure with a short interview) |
| "build the data model", after Structure | `code-data-model` |
| "scan <application>" / "scan <codebase>", "continue the scan", after Data model | `code-inventory` |
| "update the knowledge base", "rescan", "the boot file changed" | plan the rescan first (below), then the skills it names |
| "rescan the fix of security group <groupKey>", "rescan the logging fix", "this issue is fixed, check it" | the `activities` skill: the `activity` procedure's section "Rescan a fix" |
| "clean up the knowledge base", at the end of a pass | `code-cleanup` |
| "trace the flows", "follow the entry points", "trace this thread", after Inventory | `code-flows` (each entry point through the code to its data: who can call it, who it acts as, decision points, issues at the fix location) |
| "trace the screens", "map the screens", "what can users do in <app>", after Inventory of a web or mobile app knowledge base (kind `web-app` or `mobile-app`) | `code-screens` (in place of Flows for a web or mobile app: each screen, by route or a view the app's state picks, its dialogs, panels, tabs and wizard steps, and each action with who sees it and the server call it makes; no code changes) |
| "review the findings", "security review", "prioritize the issues", "plan the fixes", after Flows | `code-security-review` (groups findings by root cause and pattern, sets levels with reach, suggests priorities for the user to decide, writes fix plans; no code changes) |
| "check the logging", "audit coverage", "logging and audit", "is <application> logging what audit needs", after Flows | `code-logging` (audit coverage per flow, log-quality findings and groups, a proposed logging policy; on a knowledge base built before log facts it adds them first; no code changes) |
| "map the access control", "who can call what", "who sees what", "access matrix", "access rules", after Flows (or Screens for a web or mobile app) | `code-access` (the application's roles in its words, what each role can do on every traced API, and the Access rules document; for a web or mobile app, what each role sees; reads the flows or screens, no code changes) |
| "performance", "find the slow requests", "reliability", "what happens when a dependency fails", "LLM cost", "where do we call the model", "why is this screen slow", after Flows (a server) or Screens (a web or mobile app) | `code-performance` (hot spots from each flow's calls: N+1 queries, unbounded reads, slow calls on a request, missing timeouts, retried writes that repeat, partial writes, model calls in loops or with unbounded context; a short list of findings by priority, P1 first, from the code; on a knowledge base inventoried before call effects it reads only the files on traced paths first; for a web or mobile app, by screen: calls in a row that needn't be, a page that waits for one call, long lists, late answers, double submits, lost work; no code changes) |
| "draw the diagram for flow <route> in <application>", "draw the services diagram for <application>", "draw ER diagram <id> for <application>", "an ER diagram of <classes>", "redraw the diagram" | `code-diagrams` (one diagram on request, for a person, saved on the flow's, the App services or the ER diagrams page) |
| "write the services overview for <application>", "rewrite the services overview" | `code-structure`, its section "Adding or rewriting the services overview" |
| "write the flow summaries", "add summaries to the flows" | `code-flows`, its section "Adding summaries to flows already traced" |

## Rescans: plan, show, then run

Once a knowledge base exists, any further run is a rescan. Plan it before fetching a pass's skill; the plan
decides which passes run, in which mode, and over which files and flows. Every step it skips is skipped for a
stated reason.

**1. Find what changed or what the user wants.** Start from `getCodeScanStatus({ application, view: "summary" })`.
- **Skill updates** (`skillGaps`): each pass that ran with an older skill than the one served, and what the
  newer versions add. An aspect with an add step (`aspects`, each with the skill `section` to run) becomes an
  **add run** of that pass: `startCodePass({ ..., mode: "add", aspects })` (inventory: `startCodeScan({ ...,
  mode: "add", aspects, rescan: "skill-older-than:<version>" })`). The existing records stay; only the aspect is
  added. A pass whose gap shows `aspects: "none"` re-reads its files with `skill-older-than` in a normal run.
  A row for `boot` means the boot file needs the `code-boot` section named there first.
- **Fixes waiting for verification** (`listRescanDue({ application })`): each done fix whose findings wait for a
  rescan, with the files and flows to check, deployed fixes first. Each is a goal (below; the `activity` skill,
  section "Rescan a fix"). Its `trustRecheck` lists runtime lines of the Trust model dated before the latest
  deploy: re-check them (read-only) and update the boot file.
- **Change-driven** (no specific goal: "update the knowledge base", "rescan"):
  - **Boot file:** compare the stored boot file (`getBootFile`) with the local one, section by section.
    The first pass that reads a changed section is where the rescan starts. The passes before it are
    skipped ("boot section X doesn't feed pass Y").

    | Boot section changed | Passes |
    |---|---|
    | Starting points, how they connect, exclusions, the folders found | Census and Structure, then what they feed |
    | Data model files | Data model |
    | Important areas | Flows |
    | Trust model | Flows for the entry points it opens or closes (`markFlowsStale({ kind: "trust" })`), the security review for the findings it puts in or out of scope; confirm the lines the person reviewed (`code-boot`, section 8) |
    | Logging | Logging |
    | Notes and starting information | the first pass whose work they change |

    A boot change that affects every file means rescanning all of them in that pass.
  - **Code:** `listCodeChanges` / the pre-pass. Only changed, added, renamed and removed files go through
    the inventory. The flows to settle are the stale ones (`getFlowWork({ scope: { stale: true }, index: true })`),
    each with why (`staleKind`): flows stale only because their pipeline changed are rechecked against one
    pipeline check; the others are traced again (`code-flows`, "Stale flows and the pipeline check").
  - **Answers:** questions answered since the last run (`listOpenQuestions`, assumptions) re-open the flows
    that asked them or that rest on them.
  - **Corrections:** `listCodeCorrections({ application })` lists facts a flow found wrong that the
    inventory or Structure still holds. Rescan those files or pipelines.
- **Goal-driven** (the user names an outcome, such as "this issue is fixed, check it", "re-check the
  findings in area X", "re-trace the flows that reach Y"): work out from the knowledge base which parts carry
  the goal.
  - **Findings:** `listCodeFindings` and `getCodeFlow` give the flows linked to a finding and the file
    where its fix goes.
  - **Inventory:** re-inventory only the files whose own facts the goal changes. For a fixed issue, that
    is the fix file, when the issue was a local one.
  - **Flows:** re-trace only the flows that reached it.
  - **Redo** ("review group X again", "redo the flows of this file", "the data model of these entities is
    wrong"): a run with `mode: "redo"` and one `scope` (`codebase`, `files`, `entities`, `flows`, `handlerKeys`,
    `group` or `work`). The start resolves it to flows, files and findings; the pass re-derives those from the
    code. Every change it makes is logged and can be undone (`listCodeChanges`, `undoCodeChange`).

  Unrelated changes, such as files added meanwhile, are left for a change-driven run. The plan names them
  as skipped.

**2. Check against the facts the knowledge base holds.**
- Content hashes: a stored file's, and the hash a trace recorded for each file on its path.
- `getFlowWork` stale entries: `staleKind`, `staleReason`, `staleFiles` (before and after hashes).

A hash that didn't change means the part didn't change. A changed hash still needs judgment: a reformat or
an unrelated method doesn't change a flow's decision points. Say why you keep or skip it.

**3. Show the plan before running.** Before any pass runs, show the user:
- the passes in order, each with its mode (add, redo, or a scoped run) and the files, pipelines and flows it
  covers;
- what is skipped, and why;
- the estimated cost: files × typical tokens per file, flows × the earlier per-flow cost from
  `getCodeScanStatus` (rechecks against a pipeline check cost a fraction of a trace).

Run the plan once the user agrees. When the user asked you to work on your own, show the plan and go on without
waiting; stop only for the budget, a blocking question, or an error the skill doesn't cover. Then fetch each
pass's skill and follow it in the plan's mode.

**4. Record it.**
- Pass the plan's scope to the pass's procedure, so the run's report shows what it covered.
- Record issues the code now fixes as `resolved` (with what fixes them) in the save of the file or the flow
  that re-checked them, never by editing findings directly.
- A re-trace gets the earlier trace's facts (decision points, issues, settled concerns, questions, the
  files that changed), not its story. Write the story fresh from the code.
- A verified fix records the runs that checked it on its work (`saveKbWork({ workId, evidence: { scans } })`).

`getCodeScanStatus({ application, view: "summary" })` shows which passes have run (`passes`), the open questions, the
budget, and `next`: the pass to run next with its skill (none while a run is open or a blocking question waits, and
`why`). When the user just says "build the knowledge base" or "continue", run `next.skill`, and after each pass
check `next` again and go on to it, at a budget checkpoint, without waiting for a handoff.
**A budget the user names at any point** ("keep it under $200", "you have $50 more") is set at once with
`setKbBudget({ application, usd, note })` (the knowledge base's total, so add what was already spent when they
mean "more"); confirm it from `budget` in the summary and carry on. No budget set shows as `policy: null`: say
"no budget set" rather than stopping.

**Build report** ("show the build report for <name>"): from `getCodeScanStatus({ application, view: "summary" })`, in a few lines: the passes
run and the next one, open and blocking questions, and the cost. Give one total: `budget.spent` (and the budget's
total, if set) when `budget.measured` is true; otherwise say "cost not measured (no telemetry)". No cost per pass.
For the run history ("what ran in this session", "the runs so far"): `getCodeScanStatus({ application, view: "runs",
sessionId? })`, each run's counts, cost and summary with the totals. Keep no local report or log files of runs.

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
  triggers and configuration keys, the repository's URL, branch and HEAD, renames since a commit, the
  security checklist hits (`checks.mjs`: core rules plus the knowledge base's own, `--rules`), and the log
  calls and swallowed errors (`logs.mjs`; the codebase's wrappers and audit helpers with `--log-wrapper` and
  `--audit-helper`, and the logger objects its logging lanes name with `--log-receiver`);
- `args.mjs`: the scripts' shared argument check. `prepass.mjs` and `log_facts_file.mjs` take `--config
  <settings.json>` (the same settings as JSON, camelCase: `{ "only": [...], "logReceiver": [...], "logWrapper":
  [...], "auditHelper": [...] }`); put lists of more than a few values there instead of repeating flags. An
  unknown flag, an empty value or a stray argument stops the script, and its summary shows `requested` against
  `written` (with `unmatchedOnly`), so a list lost on the way shows at once;
- `logs.mjs`: the log-call extractor: each call through a framework logger, a wrapper or an audit helper,
  with its level, message template, argument expressions and whether it sits in an error handler, and each
  caught error with no log and no rethrow;
- `log_facts_file.mjs`: the log facts of a batch of files as one file to upload (the pre-pass calls joined with
  the judgments per symbol), so large files' facts never pass through the conversation;
- `log_report.mjs`: the codebase-wide view of its log calls from a manifest (counts, and candidates the
  logging pass judges across files, including arguments that name a sensitive value or log a whole object);
- `checks.mjs`: the security checklist: line patterns for code that needs a security answer (outbound URLs,
  file paths, redirects, raw HTML, commands, deserializers, identity from the request, scope bypasses, guard
  defaults, token issue and lifecycle, weak random and crypto, secrets, logging of sensitive values);
- `plan_batches.mjs`: the startCodeScan inputs from a manifest, as a file to upload (`start --out`), the ordered batches to read, and (`logs`) the
  batches of files with log calls for the logging pass's add mode.
