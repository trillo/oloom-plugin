---
name: code-knowledge
description: Build or update an application's code knowledge base in Oloom — a structured, evolving inventory of its source code (files, symbols, triggers, data, conventions), owned by the user's organization. Use when the user asks to set up, bootstrap, build, scan or update the knowledge base for an application or its repositories, or says "bootstrap is ready".
---

# Code knowledge

The procedure for this skill lives in Oloom as the system skill `code-inventory`. Fetch it with
`getSkill({ name: "code-inventory", agentId })` and follow it exactly. Resolve `agentId` the way the
`dynamic-skills` skill does — this session's coding agent. If the call fails (not signed in, or the
`oloom` MCP server isn't connected), say so and stop; don't improvise the procedure.

Scripts for this skill are local, in `scripts/` next to this file: `bootstrap.mjs` (reads and checks
`oloom_boot/oloom_bootstrap.md`, clones listed URLs, writes the machine state in `~/.oloom/`). Run it
with `node`.
