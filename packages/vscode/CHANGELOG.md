# Changelog

## 0.1.0 — first public version

- Dashboard with totals, the next task and why, a tier legend that filters, and Board and Tasks views with search and filters
- Plain command names: Dashboard, Copy Next Task, Routing Rules, Preview Rule Changes, Set Up Agents, Usage and Cost, Refresh, Get Started
- Get Started walkthrough; the dashboard explains what to do in folders without `openspec/` and picks the plan up when it appears
- Change a task's tier from the dashboard, saved to `.specsquad/decisions.jsonl`
- Next up and Recently finished views, status bar item
- Inline validation for `.specsquad/routing.yaml` and a preview of which open tasks an edit would move
- Generate `specsquad-<tier>` Claude Code subagents from the routing rules
- Usage and cost report from Claude Code's local subagent transcripts, read from a folder you choose once per workspace
- The generated `specsquad-reviewer` agent has read-only tools (Read, Grep, Glob)
