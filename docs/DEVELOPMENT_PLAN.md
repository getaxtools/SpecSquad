# SpecSquad — Development Plan

Source spec: [SpecSquad: VS Code Extension Product Spec](https://claude.ai/artifact/PQ4cytGGuaGJKeMCJL57cK) (2026-12-06).
This plan turns that spec into buildable work. It follows the spec's four phases and three gates and adds a Phase 0 for setup.

---

## 1. What we are building (one paragraph)

A local-only toolchain with one shared core:

- **`@specsquad/core`** — plain Node/TypeScript library. Parses `openspec/changes/**`, loads `.specsquad/routing.yaml`, assigns each task a tier (override → first matching rule → default), and reads/writes `.specsquad/decisions.jsonl`.
- **`specsquad` CLI** — `next`, `list`, `explain`, `gen-agents`, `dry-run`, `override`, `record`. Works without VS Code.
- **MCP server** — same operations, exposed to Claude Code as tools.
- **VS Code extension** — the plan board (webview), next-up queue, recently finished feed, tier overrides.
- **Generated Claude Code subagents** — `.claude/agents/specsquad-<tier>.md`, one per tier, `model` + `effort` set in frontmatter.

Everything is read-only against OpenSpec files. SpecSquad writes only `.specsquad/**` and `.claude/agents/specsquad-*.md`.

---

## 2. Tech choices

| Area | Choice | Why |
|---|---|---|
| Language | TypeScript (strict), Node 20+ | Same code runs in CLI, MCP server and the VS Code extension host |
| Repo | npm workspaces monorepo | Four packages share one core; no extra tooling to install |
| Build | `tsup` for packages, `esbuild` for extension + webview | Fast, single-file bundles that `vsce` packages cleanly |
| Tests | `vitest` + fixture repos; `@vscode/test-electron` for a few extension smoke tests | Parser and engine are where bugs will live; test them hard |
| YAML / schema | `yaml` + `zod` | Clear error messages with line numbers for a bad policy file |
| Globs | `picomatch` | `paths_any` rules |
| Markdown | Line-based parser for `tasks.md`; `remark` only if needed | tasks.md is a simple checkbox list; a full AST is overkill |
| Watcher | `vscode.workspace.createFileSystemWatcher` in the extension, Node's recursive `fs.watch` in CLI watch mode | Native in each host. `chokidar` was planned, but Node 20+ watches recursively on all three platforms, and the CLI stays dependency-free apart from core |
| MCP | `@modelcontextprotocol/sdk`, stdio transport | Standard for Claude Code |
| Webview UI | Plain TypeScript + DOM (`textContent` only) + CSS using VS Code theme variables | No framework dependency (~6 KB bundle), no innerHTML, looks native in light/dark/high-contrast |

---

## 3. Repository layout

```
auto-pilot/
  package.json                # workspaces
  packages/
    core/                     # @specsquad/core
      src/
        openspec/             # parser: changes, tasks.md, design.md, spec deltas, archive
        policy/               # routing.yaml schema, loader, validator
        engine/               # signal extraction, rule matching, tier resolution, explain
        decisions/            # decisions.jsonl read/append, current-state fold
        queue/                # status derivation + next-up ranking
        agents/               # subagent file generator
      test/fixtures/          # small OpenSpec repos covering edge cases
    cli/                      # `specsquad` bin
    mcp/                      # `specsquad-mcp` stdio server
    vscode/                   # extension + webview
      src/extension.ts
      webview/
  docs/
    DEVELOPMENT_PLAN.md
    policy-reference.md       # written in Phase 1
  openspec/                   # dogfood: SpecSquad's own work is planned as OpenSpec changes
```

---

## 4. Core data model

```ts
type Change = {
  id: string;                    // folder name
  archived: boolean; archivedAt?: string;
  hasProposal: boolean; hasDesign: boolean;   // presence only: bodies are not held in memory
  designPaths: string[];                      // paths named in design.md, for `paths_any` rules
  deltas: { capability: string; kind: 'added' | 'modified' | 'removed' | 'renamed'; count: number }[];
  tags: string[];                // from proposal front matter or a `Tags:` line (to be decided, see §9)
  tasks: Task[];
  status: 'proposed' | 'ready' | 'in_progress' | 'review' | 'done' | 'archived';
};

type Task = {
  key: string;                   // stable id, see "task identity" below
  changeId: string;
  number: string;                // "2.3"
  section: string;               // "## 2. Backend"
  text: string;
  done: boolean;
  paths: string[];               // paths named in the task or its change's design.md
};

type Routing = {
  taskKey: string;
  tier: string; model: string; effort: string;
  source: 'override' | 'rule' | 'default';
  ruleIndex?: number;
  reason: string;                // "rule #1 (critical): text matched 'auth'"
};
```

**Task identity.** Task numbers shift when people edit `tasks.md`, so an override keyed on `"2.3"` can land on the wrong task. Key = `changeId` + normalised task text hash, with the number kept as a fallback hint. When a keyed task disappears, its override is reported as orphaned rather than silently moved.

**Status derivation** (the spec names six columns but not the rules; proposed defaults):

| Column | Rule |
|---|---|
| Proposed | Change has no `tasks.md`, or it has no tasks |
| Ready | Has tasks, none ticked |
| In progress | Some tasks ticked |
| Review | All ticked, and the policy requires review for a tier used in the change, and no review record yet |
| Done | All ticked and reviewed (or no review needed), not yet archived |
| Archived | Folder is under `openspec/changes/archive/` |

**Next-up ranking** (default, shown with a reason on each row): in-progress changes before ready ones → older change first (folder mtime / git first-commit date) → first unticked task in file order. `limits.max_parallel` caps how many changes can be "in progress" at the head of the queue.

**Decisions file.** `.specsquad/decisions.jsonl`, append-only, one JSON object per line: `{ts, by, kind: 'override'|'run'|'review'|'clear', taskKey, tier, source, rule, reason}`. Append-only JSONL merges cleanly in git; current state is "last record per task wins". Automatic rule matches are **not** written on every scan (that would churn git); they are recorded only when the orchestrator actually runs a task (`specsquad record`), which also gives the "share routed below Opus per week" metric.

---

## 5. Phases

Each phase ends in a gate from the spec. Work inside a phase is listed in build order.

### Phase 0 — Setup (≈2–3 days)

- [x] `git init`, workspaces, TS config, lint/format, vitest, CI (GitHub Actions: build + test on Windows and Linux).
- [x] `openspec init` in this repo; write Phase 1 as OpenSpec changes so SpecSquad plans its own build (use the tool on itself). `openspec/` now holds one change describing this work, so `specsquad list`, `next` and `watch` answer questions about SpecSquad itself. Each change records what it changes as spec deltas under `specs/`, and `core/test/dogfood.test.ts` fails the build if one does not — the tasks say what was done, the deltas say what the result has to keep doing. Deliberately thin: git history already records delivered work, so finished changes are not re-told here as archive folders.
- [x] Fixture repos: `basic` and `legacy-zod`, plus unit fixtures. **Decided against more whole repos.** The cases this item listed are covered by unit fixtures in `core/test/edge.test.ts` (every delta kind, malformed `tasks.md`, CRLF); rebuilding them as repos would add maintenance without adding coverage. "A real repo that is not a fixture" is covered instead by this repo's own `openspec/`, read in `core/test/dogfood.test.ts`.
- [x] Spike: confirm exact OpenSpec on-disk format and which commands give JSON (`openspec list`, `openspec show --json`, `openspec validate`). Decide parse-files vs shell-out per field.
- [x] Spike: confirm Claude Code subagent frontmatter — `model` aliases, `effort` values and which models accept which effort levels. Record the findings in `docs/policy-reference.md`.

### Phase 1 — Dogfood: core, policy, subagents, CLI (≈2 weeks)

- [x] **Parser** — changes, tasks.md checkboxes, design.md path extraction, spec delta kinds, archive. Fixture-tested.
- [x] **Policy loader** — zod schema for the spec's example (`version`, `default`, `tiers`, `rules[].when.{text_any, paths_any, delta_any, tag_any, size}`, `review`, `limits`). Errors point at the YAML line.
- [x] **Routing engine** — signal extraction, rule matching (first match wins), override → rule → default, human-readable `reason`.
- [x] **Decisions store** — append, fold to current state, orphan detection.
- [x] **Subagent generator** — `specsquad gen-agents` writes `.claude/agents/specsquad-{tier}.md` (+ reviewer). Body tells the agent: implement exactly one task, tick its checkbox, keep OpenSpec files valid. Files carry a "generated — do not edit" header; regenerated when the policy changes.
- [x] **CLI** — `init`, `validate`, `list`, `next --json`, `explain <task>`, `gen-agents`, `override`, `clear`, `record`, `review`, `dry-run`, `report`, `watch`. `watch` reprints the queue as the repo changes (`--json` gives one snapshot object per line) on top of core's `ProjectStore`.
- [x] **Orchestrator glue** — a short snippet for the existing orchestration skill: call `specsquad next --json`, dispatch to `subagent_type: specsquad-<tier>`, then `specsquad record`.
- [ ] **Run it** on one real long-running OpenSpec project for 1–2 weeks with a hand-tuned policy. Capture baseline: tasks per tier, rework, cost per task where available. Blocked on a real project, not on code.

**Gate 1 — routing saves cost without rework.** Most tasks routed below Opus; rework rate on light tasks no worse than the pre-SpecSquad baseline.

### Phase 2 — Private beta: board, queue, MCP (≈3 weeks)

- [x] **Extension shell** — activates when `openspec/` exists; status bar item ("3 in progress · next: 2.3 heavy"); commands palette entries.
- [x] **Plan board webview** — six columns, one card per change, progress bar from checkboxes, tier chips.
- [x] **Task drill-down** — expand card → tasks with status, tier, model, effort, reason; one click opens proposal / design / delta files.
- [x] **Next-up queue** and **Recently finished** (tree views in the side bar, reusing core).
- [x] **Live updates** — file watcher → re-parse only the touched change → post diff to webview. Debounced; must stay smooth with 100+ changes.
- [x] **MCP server** — tools: `list_changes`, `get_change`, `next_task`, `explain_task`, `record_run`. Install docs for `claude mcp add`.
- [ ] Recruit 5–10 beta users from the target segments; opt-in anonymous "board opened" count.

**Gate 2 — beta users open the board daily.**

### Phase 3 — Public version 1 (≈3 weeks)

- [x] **Overrides from the board** — tier dropdown on a task → appends an `override` record; "clear override" too. Shows who/when.
- [x] **Dry-run re-scoring** — edit `routing.yaml` → panel shows every open task whose tier would change, before save. Same as `specsquad dry-run` in CLI.
- [x] **Policy editing UX** — schema-backed validation and hover docs for `routing.yaml` (JSON Schema registered for the YAML extension). The schema is generated from the same zod schema that validates at runtime, so the two cannot drift; cross-field rules stay in `parsePolicy`, which JSON Schema cannot express.
- [x] **Cost per task report** — read Claude Code session transcripts for subagent runs, join on task key, show cost by tier. (Needs a spike: where usage per subagent run is recorded and how reliably it can be tied to a task.)
- [x] **Plan folder of the user's choice** — the dashboard loads an `openspec/` repo outside the open workspace, for the common case where the code is open in VS Code but the plans live in a separate repo. A `specsquad.rootPath` setting (machine scope: a workspace cannot set it, and a path that exists on one machine is not synced to another) and an "Open Plan Folder…" command. The folder picked is pinned to that window in `workspaceState`, and the precedence is pin, then the workspace's own `openspec/`, then the setting: writing the picked folder to the `machine`-scoped setting instead moved **every** window onto it, including ones showing a repo with its own plan, and `approvedRoots` meant they loaded it with no modal. `specsquad.rootPath` remains the fallback for a window with no plan of its own, and **Use This Workspace’s Plan** clears a pin. The board header and status-bar tooltip name the full path so it cannot be mistaken for the local repo's plan. Core needed no change: it already takes a root and already refuses a bad one on both paths. A folder outside the workspace is confirmed once in a modal naming the path, that `.specsquad/` will be created there, and that `routing.yaml` from it will choose models; the approval is kept per canonical path in `globalState`. Two things only measurement settled: a junction at `<workspace>\link\plans` compares as *inside* the workspace, so "outside" is decided after `assertRealRoot` resolves it; and `assertSafeRoot` accepts a right-to-left override, zero-width space, soft hyphen and BOM, so such a path is refused rather than shown cleaned. See `openspec/changes/chosen-plan-folder/`.
- [ ] Docs, README with GIFs, sample policy, marketplace listing (`vsce publish`), Open VSX. Done: docs, sample policy, Marketplace listing (0.1.3, hero screenshot). Open: a motion GIF (`docs/demo-gif.md`, `scripts/capture-demo.ps1`, both written — what is left is a human pressing F5 and recording) and Open VSX. **Open VSX now has OIDC trusted publishing** (checked 2026-12-19, `eclipse-openvsx/openvsx` wiki, page last edited 2026-11-05), so the earlier note here that it had no OIDC path is out of date. It still cannot be done unattended, for reasons that are the owner's and not the code's: the **first** version of an extension must be published with a PAT, trusted publishing needs namespace *ownership*, and ownership is claimed by opening a public issue on `EclipseFdn/open-vsx.org` from a signed-in Eclipse account with the Publisher Agreement signed. The wiki also does not say whether open-vsx.org itself has trusted publishing switched on (it is off by default for an operator), so that needs checking at `/user-settings/trusted-publishers` before any workflow is written. Gotcha worth keeping: the `publisher` field must match the namespace's casing exactly, or the publish is rejected.

**Gate 3 — override rate low and stable.**

### Phase 4 — Later (not planned in detail)

- [ ] **More than one plan folder at a time** — one is open today. Two would need a root per view, per tree and per status-bar item, and nobody has asked yet.

Then: paid team tier, running agents from the board, other spec formats.

---

## 6. Testing strategy

- **Core: most of the tests.** Golden-file tests per fixture repo: parsed model, statuses, queue order, routing + reason. Property test: editing task text order never moves an override to a different task.
- **Policy:** every schema error has a test with the expected message.
- **CLI/MCP:** snapshot JSON output; MCP tested with the SDK's in-memory client.
- **Extension:** a handful of `@vscode/test-electron` smoke tests (activate, board renders, override writes a record). UI logic stays in core so it doesn't need the editor to test.
- **Safety check:** write confinement is enforced in `core/src/fs/safeWrite.ts` and covered by unit tests that assert nothing outside `.specsquad/` and `.claude/agents/specsquad-*` changes. Not yet a CI step: now that this repo has its own `openspec/`, a `git diff --exit-code openspec/` guard after the test run would enforce the read-only promise mechanically.

---

### Development agents

Project subagents in `.claude/agents/` check each feature as it is built (workflow in `CLAUDE.md`):

- **`qa-tester`** (Sonnet, high) — writes and runs tests for each new feature; reports bugs; never edits source.
- **`code-optimizer`** (Sonnet, medium) — behaviour-preserving simplification and performance work on changed files; tests must stay green.
- **`security-reviewer`** (Opus, high) — read-only review before each commit: write confinement, agent-file injection, parsing, child processes, MCP/webview.

---

## 7. Risks to tackle early

| Risk (from spec) | What we do in the build |
|---|---|
| Format drift in OpenSpec | All OpenSpec parsing in `core/openspec/`; prefer the OpenSpec CLI's JSON where it exists; fixtures pinned per OpenSpec version |
| Effort levels differ by model | Policy validator warns when a tier pairs a model with an effort it doesn't accept |
| Overrides drifting to the wrong task | Text-hash task keys + orphan report (§4) |
| Cheap tiers hurt quality | `review.after_tiers` generates a reviewer agent; `record` logs review outcome for the rework metric |
| Platform overlap | Keep the policy format portable and documented; value is the plan + routing view |

---

## 8. Proposed defaults for the spec's open questions

These unblock the build; each can be revisited at a gate.

| Open question | Default for v1 | Reason |
|---|---|---|
| Tier tags only in `.specsquad`, or also in tasks.md? | Only `.specsquad`, but **read** an optional `[tier:heavy]` tag in task text as a rule signal | Keeps OpenSpec files untouched (principle 5) while letting spec authors hint |
| Extension calls the orchestrator, or only answers it? | Only answers (CLI + MCP) | Matches "read-only first" and "running agents" being out of scope |
| Open source / paid / open core | Core, CLI, MCP and extension open source (MIT); decide team tier at Phase 4 | Crowded viewer space; adoption matters more than early revenue |
| OpenSpec stores in v1? | Later (Phase 4) | Already listed there in the roadmap |
| Product name | **Decided: SpecSquad.** Packages under `@specsquad/*`, CLI `specsquad`, repo folder `.specsquad/` | — |

---

## 9. Decisions needed before Phase 1 starts

1. **Dogfood repo** — which existing OpenSpec project runs SpecSquad in Phase 1?
2. **Where change tags live** — proposal front matter vs a `Tags:` line in `proposal.md` (affects `tag_any` rules).
3. **Publisher** — VS Code Marketplace publisher ID and npm scope.
