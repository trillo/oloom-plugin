---
name: comprehension
description: How to analyze past coding-agent work from Trillo Observability telemetry — find an agent, narrow to a topic, pull executions, and answer questions scoped to that agent or topic. Use when the user wants to understand prior work, asks "what has agent X been doing", "why did these runs fail", or wants to explore the knowledge base of past executions.
---

*© 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.*

# Comprehension

The procedure for this skill lives in Oloom as the system skill `comprehension`. Fetch it with
`getSkill({ name: "comprehension", agentId })` and follow it exactly. Resolve `agentId` the way the
`dynamic-skills` skill does — this session's coding agent. If the call fails (not signed in, or the
`oloom` MCP server isn't connected), say so and stop; don't improvise the procedure.
