# SpecSquad

SpecSquad reads an OpenSpec repo, shows the plan, and routes each task to a Claude model + effort tier from a policy file. Plan and scope: `docs/DEVELOPMENT_PLAN.md`.

## Layout

- `packages/core` — `@specsquad/core`: OpenSpec parser, policy, routing engine, decisions store, queue, agent generator. Plain Node, no VS Code imports.
- `packages/cli` — `specsquad` command. Thin wrapper over core.
- `packages/mcp` — `specsquad-mcp` stdio MCP server (tools in `packages/mcp/README.md`).
- `packages/vscode` — VS Code extension. `src/model.ts` and `src/messages.ts` are vscode-free and unit-tested; `src/extension.ts`, `board.ts`, `trees.ts` are the host glue; `webview/board.ts` is the board UI (DOM + `textContent` only, strict CSP). Run it with F5 ("Run SpecSquad extension (sample repo)").
- `ProjectStore` (core) keeps a project loaded and re-reads only touched change folders; long-lived hosts use it.

## Commands

- `npm install` — install all workspaces
- `npm run build` — build all packages
- `npm test` — run all tests (vitest)
- `npm run typecheck`
- `npm run package -w specsquad-vscode` — production bundle + `packages/vscode/specsquad.vsix` (local file; publishing needs the owner's publisher ID and OK)

## Rules

- OpenSpec files are read-only. SpecSquad writes only `.specsquad/**` and `.claude/agents/specsquad-*.md` in the target repo, and every write goes through `core/src/fs/safeWrite.ts`.
- Logic lives in core; cli/mcp/vscode only parse input and format output.
- No network calls. No new dependency without a reason in the commit message.
- Child processes: `execFile`/`spawn` with argument arrays only.

## Development workflow (agents)

Three project agents live in `.claude/agents/`:

| Agent | When | Edits? |
|---|---|---|
| `qa-tester` | After each feature or fix, before calling it done | Tests and fixtures only |
| `code-optimizer` | After QA passes, on the changed files | Source, behaviour-preserving |
| `security-reviewer` | Before every commit touching `packages/*` | No (read-only) |

Loop for every feature:

1. Build the feature with its basic tests.
2. Run `qa-tester` on it. Fix any bugs it reports, then re-run it until PASS.
3. Run `code-optimizer` and `security-reviewer` in parallel on the diff.
4. Fix BLOCK findings from security, re-run tests, then commit.

The generated routing agents (`specsquad-light`, `specsquad-heavy`, …) are SpecSquad's product output for user repos — do not confuse them with these dev agents.
