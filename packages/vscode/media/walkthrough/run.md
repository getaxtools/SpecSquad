# Run and measure

1. **SpecSquad: Copy Next Task** copies the next task's reference, for example `add-auth#1.2`.
2. In your coding agent, ask for that task with its tier agent, for example *"Use specsquad-heavy to do add-auth#1.2"*. An orchestrator can do this itself with the `specsquad-mcp` server (`next_task`, `record_run`).
3. To see tokens per tier and per task, run `specsquad report` from the SpecSquad command line tool in this folder. Add `prices:` to the routing rules to see cost as well.
