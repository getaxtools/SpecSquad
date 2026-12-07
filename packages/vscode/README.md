# SpecSquad for VS Code

See your whole OpenSpec plan in one board, and route every task to the right Claude model and effort level from a policy file you review in git.

## What you get

- **Plan board**: one card per OpenSpec change in six columns: Proposed, Ready, In progress, Review, Done and Archived. Each card shows its progress from `tasks.md` and how many open tasks sit in each tier.
- **Task drill-down**: open a card to see its tasks with tier, model, effort and the reason for each tier. Proposal, design, tasks and spec files open in one click.
- **Tier overrides**: change a task's tier from the board. The choice is saved to `.specsquad/decisions.jsonl` with who made it and when; pick "use policy" to undo it.
- **Next up / Recently finished**: side bar views with the ranked queue and a feed of finished work. The status bar shows the next task.
- **Policy editing**: `.specsquad/routing.yaml` gets inline errors. A line at the top shows how many open tasks your unsaved edit would move to another tier, and you can list them before saving.
- **Tier subagents**: "SpecSquad: Generate Tier Subagents" writes `.claude/agents/specsquad-<tier>.md` with the model and effort from your policy.
- **Cost report**: "SpecSquad: Show Cost Report" adds up tokens, and cost if you set prices, per tier and per task. It reads Claude Code's local subagent transcripts.

Everything runs locally. SpecSquad never edits your OpenSpec files: it writes only `.specsquad/` and its own `specsquad-*` agent files.

## Getting started

1. Open a folder that has an `openspec/` directory. SpecSquad activates on its own.
2. Run **SpecSquad: Open Plan Board**.
3. Run **SpecSquad: Open Routing Policy** to create `.specsquad/routing.yaml` from the default policy, then adjust the tiers and rules.
4. Run **SpecSquad: Generate Tier Subagents**, and let your orchestrator call the `specsquad-mcp` server (`next_task`, `record_run`) or the `specsquad next --json` CLI.

## Settings

| Setting | Default | |
|---|---|---|
| `specsquad.userName` | your OS user | Name stored with tier overrides |
| `specsquad.transcriptsDir` | found automatically | Claude Code project folder for the cost report |

## Workspace Trust

SpecSquad reads a policy that anyone with commit access can change, and it writes files. It therefore runs only in trusted workspaces.
