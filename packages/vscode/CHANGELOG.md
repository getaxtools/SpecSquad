# Changelog

## 0.3.2

- A plan folder you pick belongs to the window you picked it in. **Open Plan Folder…** saved the folder to `specsquad.rootPath`, which is per machine, and that setting beat a workspace's own `openspec/` — so choosing a folder in one window moved **every** other window onto it, including windows open on a repo with a plan of its own, and because the folder was already approved they switched silently, with no dialog. The choice is now kept per window, and the order is: the folder this window was pointed at, then the workspace's own `openspec/`, then the setting. **SpecSquad: Use This Workspace’s Plan** hands a window back to its own plan. `specsquad.rootPath` keeps its job as the fallback for a window whose folders hold no `openspec/`, which is what it was added for.

## 0.3.1

- Never published: this version was released to the repository but no tag was cut, so its changes reach users in 0.3.2. Nothing a user can see had changed. This release corrects comments in the source: one of them claimed that a section heading can never be empty, which is wrong twice over — tasks written before any heading carry an empty name, and a heading of bare hashes trims to nothing — and it was the stated reason the whole-change Focus was safe. It is safe, for a different reason, now written down. Two other comments described the per-change tabs removed in 0.3.0 and documented nothing.

## 0.3.0

- A **Finished** view, for work the product never showed. Done and archived changes are listed newest first, grouped by the date in their archive folder, and the summary counts them where it used to leave them out entirely. A change that is finished but was never archived is listed too — a repo that records finished work in git rather than re-telling it as archive folders had no completed work on the board at all. Such a change carries no date, and the view says "No date recorded" rather than inventing one from a file's modification time or a commit, both of which answer a different question. Done and Archived come off the board now that the view holds them.
- A **Timeline** view, and the records to fill it. Nothing in SpecSquad knew when anything happened: a tick in `tasks.md` is a boolean, and a `run` record marked a dispatch with nothing marking the end. `specsquad complete <runId> pass|fail` closes a run, and from a start and an end a task has a duration; a change's span is its tasks' earliest start to their latest completion. Work finished before any of this was recorded is listed as **not recorded** rather than drawn as having taken no time, and a repo that has timed nothing gets an explanation instead of an empty chart.
- Dates on the timeline come from SpecSquad's own records or from an archive folder's name, and from nowhere else. Not a file's modification time, which a clone sets; not a date in a proposal, which anyone can write; not a commit date, which a rebase rewrites. An archive folder records a *day*, so such a change shows "archived 2026-02-10" with no duration — mixing a day with a timestamp to produce a number would be the invented precision this avoids.
- A **Specs** view, for the question the board never answered. `openspec/specs/` holds the requirements a system has already agreed, and SpecSquad routed work against specs it never displayed — requirements reached the screen only as a `+5` chip on a card. The view lists each capability with its requirements, opens any one at its line in `spec.md`, and shows beneath it what the open changes propose to add, change, remove or rename there, naming the change. A capability that exists only in an open change is listed too, marked **Proposed** — otherwise a brand-new capability would be invisible until its change was archived, in the one view meant to say what the system does. This repo is that case: it has no merged specs at all, and the view now shows the three capabilities its open changes propose.
- The board can speak the words you already use. A `specsquad.vocabulary` setting picks Azure DevOps (epic, story, task, area path), Jira (epic, story, sub-task, component) or OpenSpec's own (change, section, task, capability); SpecSquad asks once the first time you open a board, and a **Words** picker in the board's header changes it any time after that — the prompt only ever appears once, so until now a board you had dismissed it on could only be changed from Settings. Whichever you pick, OpenSpec's own word stays beside it, so the board and the files on disk are recognisably the same thing.
- A change's tasks are grouped by the headings in its `tasks.md`, and each group carries a status of its own. A group whose tasks are all ticked now reads **Done** and starts collapsed, instead of being drawn as struck-out rows inside a column saying In progress — which is the board saying "in progress" about finished work. Nothing about a change's own status, the queue or any count has changed; the group status is worked out for display.
- **Focus** on any group opens it on its own, with its tasks laid out in three columns: not started, started, and done. Three, not four: a task in OpenSpec is a checkbox, so "done" is the file's answer, and "started" comes from a task having been sent to a model without being ticked yet. There is no per-task review state to show, because a review is recorded against a whole change.
- The summary counts the capabilities the open changes touch.
- **Focus** is a button now, not a third pill. It sat beside a status chip at the same size with the same muted outline, so the one control that opens a section on its own read as a label. It has a filled surface and an icon, and the section heading beside it does the same thing — both say "Click to focus" on hover. A collapsed change says what opening it reveals, since Focus lives inside.
- **Focus** works on a whole change too, not only one of its sections: every task in it, in the same three columns. A change with no tasks does not offer it, since there would be nothing to show.
- The summary is tighter. Next up no longer stretches to the height of the figures beside it, the figures fit on one line rather than dropping one onto a row of its own, and the tier legend sits on one line instead of two.
- The walkthrough opens by itself the first time SpecSquad runs on a machine with no plan folder to show. It explains the dashboard, the routing rules and the agents; it appeared only if you went looking for it, which is the wrong way round for the one window where nothing else is on screen. Once only, and never when a plan is already loaded.
- The status bar says it can be clicked. It always could, but only the tooltip for a waiting task mentioned it — so a repo with nothing ready, or one SpecSquad could not read, gave no sign the item did anything.
- An archive folder's date has to be a real date. `2026-02-30` used to be accepted on its shape and then rolled forward to March 1 by the date parser, showing a day that was not the one on disk; `9999-99-99` would have pinned its group to the top of the one view meant to show what shipped most recently. Either is now treated as undated, with the whole folder name kept as the change's id so nothing is lost, and a warning naming the folder.

## 0.2.2

- The status bar tooltip now always names the plan folder SpecSquad is reading. It used to show the path only for a folder outside the workspace, on the grounds that otherwise you know where you are; but the dashboard header shows the *project* name, which an OpenSpec `config.yaml` can set to a product name, so a window reading one repo could announce itself as another and nothing on screen said which folder the numbers came from.

## 0.2.1

- The extension is unchanged from 0.2.0. That version's tag named a commit whose tests failed on Linux, so it was never published; this is the same extension, released from a commit that passes on both Linux and Windows. The fix behind the new version is in the `specsquad watch` command, which the extension does not use: on Linux, deleting the folder it was watching made it stop silently instead of saying so.

## 0.2.0

- The plan can live in another folder. **SpecSquad: Open Plan Folder…** or the `specsquad.rootPath` setting points the dashboard at an `openspec/` repo outside the open workspace, for when your code is open in VS Code but the plans are a separate checkout. The board and status bar name the full path, so you can always tell which plan you are looking at. A folder outside the workspace is confirmed once before SpecSquad reads or writes it, and the dialog says that `.specsquad/` will be created there and that the folder's `routing.yaml` will choose each task's model. SpecSquad now also starts in every window, so a chosen folder loads without a click.
- `.specsquad/routing.yaml` now has completion and hover docs for every field, from a JSON Schema generated from the same rules SpecSquad validates with. Needs the YAML extension (`redhat.vscode-yaml`); inline errors work without it.
- The board no longer goes quiet while files are changing fast. A busy or deleted plan folder could produce a continuous stream of file events, and the old debounce restarted its timer on every one, so it never updated. Updates now arrive at least once a second however busy the folder is, and a very large batch becomes a single reload.

## 0.1.3

- The listing now opens with a screenshot of the board: changes in their status columns, each task's tier and model, and one task pinned to an override.

## 0.1.2

- Documentation uses the published name, "SpecSquad for OpenSpec".

## 0.1.1

- Display name is now "SpecSquad for OpenSpec"; the Marketplace requires a display name no other extension uses. The extension id `getaxtools.specsquad-vscode` is unchanged.

## 0.1.0 — first public version

- Dashboard with totals, the next task and why, a tier legend that filters, and Board and Tasks views with search and filters
- Plain command names: Dashboard, Copy Next Task, Routing Rules, Preview Rule Changes, Set Up Agents, Usage and Cost, Refresh, Get Started
- Get Started walkthrough; the dashboard explains what to do in folders without `openspec/` and picks the plan up when it appears
- Change a task's tier from the dashboard, saved to `.specsquad/decisions.jsonl`
- Next up and Recently finished views, status bar item
- Inline validation for `.specsquad/routing.yaml` and a preview of which open tasks an edit would move
- Generate `specsquad-<tier>` agent files from the routing rules
- Usage and cost report, read from a folder you choose once per workspace
- The generated `specsquad-reviewer` agent has read-only tools (Read, Grep, Glob)
- Set Up Agents opens the agent files as unsaved editors for you to review and save; the extension does not write them itself
- Usage and Cost shows the `specsquad report` command; the extension does not read agent transcripts
