# Changelog

## Unreleased

- `.specsquad/routing.yaml` now has completion and hover docs for every field, from a JSON Schema generated from the same rules SpecSquad validates with. Needs the YAML extension (`redhat.vscode-yaml`); inline errors work without it.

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
