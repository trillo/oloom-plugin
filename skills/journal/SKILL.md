---
name: journal
description: Keep a distilled journal of the current work as three local markdown files — workflow.md (the steps taken), issues.md (problems found), rules.md (rules discovered). Use when the user asks to journal, track, or record the work, or accepts the journal offer from oloom-overview.
---

*© 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.*

# Journal

The procedure for this skill lives in Oloom as the system skill `journal`. Fetch it with
`getSkill({ name: "journal", agentId })` and follow it exactly. Resolve `agentId` the way the
`dynamic-skills` skill does — this session's coding agent. If the call fails (not signed in, or the
`oloom` MCP server isn't connected), say so and stop; don't improvise the procedure.
