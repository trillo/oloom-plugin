---
name: activities
description: Do a piece of work from an application's Oloom knowledge base and record it - fix a security finding group, fix its logging findings, build specs for a secure AI agent (the APIs it needs and an ACL a gateway enforces), plan a modernization, plan an integration. Use when the user says "start building specs for a secure agent ... using Oloom", "fix the next security group", "fix security group <groupKey> of <application>", "rescan the fix of security group <groupKey>", "fix the open logging findings of <application>", "rescan the logging fix of <application>", "start a modernization plan", "start an integration plan", asks what activities or work there are for an application, or wants to continue earlier work.
---

*© 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.*

# Activities

The procedure lives in Oloom as the system skill `activity`. Fetch it with
`getSkill({ name: "activity", agentId, sessionId: "${CLAUDE_SESSION_ID}" })` and follow it exactly. It may
send you to an activity's own skill (for example `activity-secure-agent`); fetch that the same way. A rescan of a fix
("rescan the fix of security group …", "rescan the logging fix of …") is the `activity` procedure's section "Rescan a
fix". Don't guess other skill names; when unsure, fetch `cheatsheet`. Resolve
`agentId` the way the `dynamic-skills` skill does - this session's coding agent (none: leave it out). If the call fails (not signed in,
or the `oloom` MCP server isn't connected), say so and stop; don't improvise the procedure.

This session's id is `${CLAUDE_SESSION_ID}`: pass it as `sessionId` to `startKbWork` and `saveKbWork`, so the
record shows which sessions worked on it.
