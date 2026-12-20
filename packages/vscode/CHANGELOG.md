# Changelog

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
