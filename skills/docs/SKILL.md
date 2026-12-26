---
name: docs
description: Save, find, read and update documents (markdown — designs, PRDs, specs, plans, reports, notes) in Oloom, so the people who follow the work can see and search them. Use when the user asks to save, share, store, find, open or update a document in Oloom, to import existing markdown, and — offered once — right after writing a design, PRD, spec or report.
---

*© 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.*

# Docs

The procedure for this skill lives in Oloom as the system skill `docs`. Fetch it with
`getSkill({ name: "docs", agentId })` and follow it exactly. Resolve `agentId` the way the
`dynamic-skills` skill does — this session's coding agent (none: leave it out). If the call fails (not signed in, or the
`oloom` MCP server isn't connected), say so and stop; don't improvise the procedure.

This session's id is `${CLAUDE_SESSION_ID}`: where the procedure says to pass `sessionId` (for
example to `saveDocument`), pass this value.

Scripts for this skill are local, in `scripts/` next to this file: `collect_doc_images.mjs` (finds the
relative images a markdown file embeds and describes them for upload). Run it with `node`.
