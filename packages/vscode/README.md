# SpecSquad for VS Code

See your whole OpenSpec plan in one dashboard, and route every task to the right Claude model and effort level from routing rules you review in git.

## What you get

- **Dashboard**: totals for active changes, open and done tasks, and work waiting for review, plus the task to run next with its tier and why.
- **Board and Tasks views**: the Board shows one card per OpenSpec change in status columns. The Tasks view lists every task in one place. Both have search, a tier filter and a "Show finished" switch.
- **Tiers at a glance**: each tier's model, effort and number of open tasks. Click a tier to filter.
- **Change a task's tier**: pick a tier on any open task. The choice is saved to `.specsquad/decisions.jsonl` with who made it and when; pick "use rules" to undo it.
- **Next up and Recently finished**: side bar views with the queue and a feed of finished work. The status bar shows the next task.
- **Routing rules with a preview**: `.specsquad/routing.yaml` gets inline errors, and a line at the top shows how many open tasks your unsaved edit would move to another tier.
- **Agents**: one Claude Code subagent per tier, with the model and effort from your rules.
- **Usage and cost**: tokens, and cost if you set prices, per tier and per task, from Claude Code's local transcripts.

Everything runs locally. SpecSquad never edits your OpenSpec files: it writes only `.specsquad/` and its own `specsquad-*` agent files.

## Commands

Open the Command Palette (`Ctrl+Shift+P`) and type **SpecSquad**:

| Command | What it does |
|---|---|
| **Dashboard** | Opens the dashboard |
| **Copy Next Task** | Copies the next task's reference, for example `add-auth#1.2` |
| **Routing Rules** | Opens `.specsquad/routing.yaml`, creating it from the defaults if needed |
| **Preview Rule Changes** | Lists the open tasks your unsaved rule edits would move |
| **Set Up Agents** | Writes `.claude/agents/specsquad-<tier>.md` for every tier |
| **Usage and Cost** | Tokens and cost per tier and per task |
| **Refresh** | Reloads the plan |
| **Get Started** | Opens the walkthrough |

## Getting started

1. Open a folder that has an `openspec/` directory. Without one, the dashboard explains what is missing, and SpecSquad starts as soon as the folder appears.
2. Run **SpecSquad: Dashboard**.
3. Run **SpecSquad: Routing Rules** and adjust the tiers and rules.
4. Run **SpecSquad: Set Up Agents**, then let your orchestrator call the `specsquad-mcp` server (`next_task`, `record_run`) or the `specsquad next --json` CLI.

## Settings

| Setting | Default | |
|---|---|---|
| `specsquad.userName` | `unknown` | Name stored when you change a task's tier |
| `specsquad.transcriptsDir` | empty | Transcripts folder for Usage and Cost in workspaces where you have not chosen one. Empty: you choose the folder once per workspace |

## What SpecSquad reads and writes

- **Reads** the `openspec/` folder, `.specsquad/routing.yaml` and `.specsquad/decisions.jsonl` in the open workspace.
- **Reads**, only when you run **Usage and Cost**, the Claude Code transcripts folder you choose. The extension does not look in your home folder by itself. (The `specsquad report` CLI command does look for the folder under `~/.claude/projects` unless you pass `--transcripts`.)
- **Writes** only `.specsquad/**` and `.claude/agents/specsquad-*.md`: the default rules and agent files after you confirm, and a line in `.specsquad/decisions.jsonl` when you change a task's tier.
- **Never** changes OpenSpec files, starts other programs or connects to the network.

## Workspace Trust

SpecSquad reads rules that anyone with commit access can change, and it writes files. It therefore runs only in trusted workspaces.
