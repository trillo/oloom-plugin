---
name: design-doc
description: Write a design document (or a write-up) of past work on a topic by joining Oloom's record of the work — the why, the alternatives tried, decisions, problems, open items — with the git history of the files that work changed, for the exact current mechanics. Use when the user asks for a design doc, a write-up, a history or "how does X work and why" for something already built with a coding agent.
---

*© 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.*

# Design doc

The procedure for this skill lives in Oloom as the system skill `write-design-doc` — its
**retrospective** mode is this design-doc flow (record joined to git). Fetch it with
`getSkill({ name: "write-design-doc", agentId })` and follow it exactly. Resolve `agentId` the way the
`dynamic-skills` skill does — this session's coding agent. If the call fails (not signed in, or the
`oloom` MCP server isn't connected), say so and stop; don't improvise the procedure.

Scripts for this skill are local, in `scripts/` next to this file: `git_join.mjs` (joins a topic's
episodes to the local git history). Run it with `node`.
