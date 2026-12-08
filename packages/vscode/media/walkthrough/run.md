# Run and measure

1. **SpecSquad: Copy Next Task** copies the next task's reference, for example `add-auth#1.2`.
2. In Claude Code, ask for that task with its tier agent, for example *"Use specsquad-heavy to do add-auth#1.2"*. An orchestrator can do this itself with the `specsquad-mcp` server (`next_task`, `record_run`).
3. **SpecSquad: Usage and Cost** totals tokens per tier and per task from Claude Code's local transcripts. Add `prices:` to the routing rules to see cost as well.
