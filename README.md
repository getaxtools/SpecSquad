# SpecSquad

The VS Code extension publishes as **SpecSquad for OpenSpec**.

<!-- Hero: a still of the board. docs/demo-gif.md has the motion demo, which
     replaces this once recorded. Keep the URL absolute so it also resolves on
     the Marketplace listing and in forks. -->
![The SpecSquad board: changes in status columns, each task's tier and model, and one task pinned to an override](https://raw.githubusercontent.com/getaxtools/SpecSquad/main/packages/vscode/media/board.png)

SpecSquad turns an [OpenSpec](https://github.com/Fission-AI/OpenSpec) repo into a live plan and routes each task to the right Claude model and effort level. The routing comes from a policy file you review in git.

- **See the plan:** a VS Code board across every change, plus the next-up queue and a feed of finished work.
- **Route by policy:** `.specsquad/routing.yaml` maps tiers to model and effort, and rules map tasks to tiers. Every task shows which rule picked its tier.
- **Enforce it:** generated Claude Code subagents (`specsquad-light`, `specsquad-heavy`, …) carry the model and effort in their frontmatter. Your orchestrator asks the MCP server or CLI for the next task and dispatches it to that subagent.
- **Measure it:** tokens and cost per tier and per task, from Claude Code's own local transcripts.

OpenSpec files stay the source of truth. SpecSquad only reads them, and writes only to `.specsquad/` and its own `.claude/agents/specsquad-*.md` files.

## Packages

| Package | |
|---|---|
| [`packages/core`](packages/core) | Parser, policy, routing engine, decisions log, store, dry run, usage report |
| [`packages/cli`](packages/cli) | `specsquad` command |
| [`packages/mcp`](packages/mcp) | `specsquad-mcp` server for Claude Code ([tools](packages/mcp/README.md)) |
| [`packages/vscode`](packages/vscode) | VS Code extension ([features](packages/vscode/README.md)) |

## Quick start

```powershell
npm install
npm run build
node packages/cli/dist/index.js --cwd <your-openspec-repo> init
node packages/cli/dist/index.js --cwd <your-openspec-repo> gen-agents
node packages/cli/dist/index.js --cwd <your-openspec-repo> next
node packages/cli/dist/index.js --cwd <your-openspec-repo> watch
```

`watch` keeps reading the repo and reprints the queue as `openspec/` and `.specsquad/` change, until you stop it with Ctrl-C; `watch --json` emits one snapshot object per line for scripting. Like every other command it only reads your OpenSpec files.

- **Policy:** [docs/policy-reference.md](docs/policy-reference.md)
- **Plan and roadmap:** [docs/DEVELOPMENT_PLAN.md](docs/DEVELOPMENT_PLAN.md)
- **Extension:** press F5 in VS Code ("Run SpecSquad extension (sample repo)"), or run `npm run package -w specsquad-vscode` for a `.vsix`.

## License

MIT
