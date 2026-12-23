# SpecSquad for OpenSpec — route every task to the right model

See your whole OpenSpec plan in one dashboard, and send each task to the right AI model and effort level from routing rules you review in git.

<!-- Hero: a still of the board. vsce resolves relative image paths against the
     repo root, so this URL stays absolute. See docs/demo-gif.md. -->
![The SpecSquad board: changes in status columns, each task's tier and model, and one task pinned to an override](https://raw.githubusercontent.com/getaxtools/SpecSquad/main/packages/vscode/media/board.png)

**Nothing happens without you.** SpecSquad never edits your OpenSpec files, never starts another program and never connects to the network. It writes only `.specsquad/`, and agent files open as unsaved editors for you to review and save.

## Getting started

1. Open a folder with an `openspec/` directory.
2. Run **SpecSquad: Dashboard**.
3. Run **SpecSquad: Routing Rules** to set your tiers.
4. Run **SpecSquad: Set Up Agents**, review the files, save them.

## What you get

- **Dashboard**: totals for active changes, open and done tasks, and work waiting for review, plus the task to run next with its tier and why.
- **Board, Tasks, Finished, Specs and Timeline views**: the Board shows one card per OpenSpec change in status columns, for work in flight. The Tasks view lists every task in one place. The Finished view lists done and archived changes, newest first, grouped by the date their archive folder records — and says so plainly when nothing recorded one. The Specs view reads `openspec/specs/` and lists each capability's requirements, with what the open changes propose for it. The Timeline view draws when each change, section and task started and finished, from runs SpecSquad recorded — and says "not recorded" rather than guessing where it has nothing. Board and Tasks have search and a tier filter; the rest have search.
- **Tiers at a glance**: each tier's model, effort and number of open tasks. Click a tier to filter.
- **Change a task's tier**: pick a tier on any open task. The choice is saved to `.specsquad/decisions.jsonl` with who made it and when; pick "use rules" to undo it.
- **Next up and Recently finished**: side bar views with the queue and a feed of finished work. The status bar shows the next task.
- **Routing rules with a preview**: `.specsquad/routing.yaml` gets inline errors, and a line at the top shows how many open tasks your unsaved edit would move to another tier. With the [YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml) installed you also get completion and hover docs for every field.
- **Agents**: one agent file per tier, with the model and effort from your rules, opened for you to review and save.

## Commands

Open the Command Palette (`Ctrl+Shift+P`) and type **SpecSquad**:

| Command | What it does |
|---|---|
| **Dashboard** | Opens the dashboard |
| **Copy Next Task** | Copies the next task's reference, for example `add-auth#1.2` |
| **Routing Rules** | Opens `.specsquad/routing.yaml`, creating it from the defaults if needed |
| **Preview Rule Changes** | Lists the open tasks your unsaved rule edits would move |
| **Set Up Agents** | Opens `.claude/agents/specsquad-<tier>.md` for every tier as unsaved editors |
| **Usage and Cost** | Shows the `specsquad report` command for tokens and cost per tier and per task |
| **Open Plan Folder…** | Points this window at a plan folder elsewhere on disk |
| **Use This Workspace’s Plan** | Drops that choice, so this window reads its own `openspec/` again |
| **Refresh** | Reloads the plan |
| **Get Started** | Opens the walkthrough |

## Wiring it to your orchestrator

Let your orchestrator call the `specsquad-mcp` server (`next_task`, `record_run`) or the `specsquad next --json` CLI. Without an `openspec/` folder the dashboard explains what is missing, and SpecSquad starts as soon as one appears.

Close each run with `specsquad complete <runId> pass|fail` when it finishes. A `record_run` marks only the start, so until a run is closed the Timeline has a start with no end and honestly reports it as still running; durations appear once both ends are recorded.

## Settings

| Setting | Default | |
|---|---|---|
| `specsquad.userName` | `unknown` | Name stored when you change a task's tier |
| `specsquad.rootPath` | empty | Fallback plan folder, for a window whose own folders hold no `openspec/` |
| `specsquad.vocabulary` | `openspec` | What the board calls each level: `openspec`, `ado` or `jira` |

## Words you already use

OpenSpec has its own names for things, and a board full of them is a lot to
learn before you can read it. The **Words** picker in the board's header — or
`specsquad.vocabulary` — switches between OpenSpec's own names, Azure DevOps and
Jira, so the board uses the names you know (epic, story, task, area path) with
OpenSpec's own word beside each, so you can still find the thing on disk.
SpecSquad also asks once, the first time you open a board; it asks only that
once, so the picker is how you change your mind later.

A change's tasks are grouped by the headings in its `tasks.md`. Each group
shows how far along it is, and one whose tasks are all ticked reads Done and
starts collapsed. **Focus** opens a group on its own, with its tasks in three
columns: not started, started, and done — expand a card on the Board to reach
the Focus button on each of its groups. A group needs a heading to be focused:
tasks written before any `##` heading are listed, but have no group to open.

## Plans in another folder

If your code is open in VS Code but the plans live in a separate repo, run
**SpecSquad: Open Plan Folder…** and pick that folder. The dashboard shows its
plan, and the board and status bar name the full path so you can always tell
which repo you are looking at.

A folder outside the workspace is confirmed once before SpecSquad reads or
writes it: the dialog names the folder, says `.specsquad/` will be created
inside it, and says its `routing.yaml` decides each task's model and effort.

The folder you pick belongs to that window alone, so opening a second project
in another window still shows that project's own plan. To hand a window back to
its own `openspec/`, run **SpecSquad: Use This Workspace’s Plan**.

`specsquad.rootPath` is the fallback for a window with no plan of its own: a
workspace that has its own `openspec/` uses that instead. It is per machine, so
it is not synced between your computers and a repo cannot set it.

So that a chosen folder is there without you clicking anything, SpecSquad now
starts in every window rather than only in one that contains `openspec/`. It
does nothing in a window with no plan but register its commands, and it never
interrupts you at startup: a folder you have not confirmed stays closed until
you ask for it. If you would rather it only ran in your OpenSpec repos, disable
it for the other workspace from the Extensions view.

## What SpecSquad reads and writes

- **Reads** the `openspec/` folder, `.specsquad/routing.yaml` and `.specsquad/decisions.jsonl` in the plan folder: the open workspace, or the folder you chose.
- **Writes** only `.specsquad/**`, inside that same plan folder: the default rules after you confirm, and a line in `.specsquad/decisions.jsonl` when you change a task's tier. Agent files open as unsaved editors; you save them.
- **Never** changes OpenSpec files, reads agent transcripts, starts other programs or connects to the network.

## Compatibility

Agent files use the Claude Code subagent format. Token and cost reports come from the `specsquad report` command of the SpecSquad command line tool.

## Workspace Trust

SpecSquad reads rules that anyone with commit access can change, and it writes files. It therefore runs only in trusted workspaces.
