---
name: tracker
description: The user's own Tracker in Oloom - items to do, what they wait on, and decisions with their reasons, each with a stable number, status and priority, linked to Oloom records. Use when the user asks to add something to their tracker, mark an item done or waiting, asks "what should I work on", "what's my priority", "what's important", "show my tracker", "what did we decide about …", or to move a markdown tracker into Oloom.
---

*© 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.*

# Tracker

The procedure for this skill lives in Oloom as the system skill `tracker`. Fetch it with
`getSkill({ name: "tracker", agentId })` and follow it exactly. Resolve `agentId` the way the
`dynamic-skills` skill does - this session's coding agent (none: leave it out). If the call fails (not signed in, or the
`oloom` MCP server isn't connected), say so and stop; don't improvise the procedure.

This session's id is `${CLAUDE_SESSION_ID}`: pass it as `sessionId` to `saveTrackerItems`, so the item's
history shows the change came through this session.
