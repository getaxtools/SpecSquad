# Routing policy reference (`.specsquad/routing.yaml`)

Every open task gets one **tier**. Each tier maps to one Claude model and effort level. The tier comes from the first of these that applies:

1. a **manual override** (board dropdown, `specsquad override`), stored in `.specsquad/decisions.jsonl`
2. a **hint** in the task text: `- [ ] 2.3 Rotate signing keys [tier:critical]`
3. the **first matching rule** in `rules`
4. the policy **`default`**

Without a `routing.yaml`, SpecSquad uses the built-in default (`specsquad init` writes it out).

## Full example

```yaml
version: 1
default: standard
tiers:
  light:    { model: haiku,  effort: low,    description: "Docs, config, renames" }
  standard: { model: sonnet, effort: medium }
  heavy:    { model: opus,   effort: high }
  critical: { model: opus,   effort: xhigh }
rules:
  - tier: critical
    name: security-sensitive
    when: { text_any: [auth, payment, secret, permission] }
  - tier: heavy
    when: { paths_any: ["db/migrations/**", "src/core/**"] }
  - tier: heavy
    when: { delta_any: [removed], size: { min_tasks: 8 } }
  - tier: light
    when: { text_any: [docs, readme, rename, typo] }
review:
  after_tiers: [heavy, critical]
  reviewer: critical
limits:
  max_parallel: 3
prices:            # optional, USD per million tokens; SpecSquad ships none
  opus:   { input: 0, output: 0, cache_write: 0, cache_read: 0 }
```

## Fields

| Field | Meaning |
|---|---|
| `version` | Always `1`. |
| `default` | Tier used when nothing else applies. Must be a tier name. |
| `tiers.<name>` | Lowercase letters, digits and `-`, at most 32 characters. `model`: `haiku`, `sonnet`, `opus`, `fable`, `inherit` or a full id such as `claude-sonnet-5-5`. `effort`: `low`, `medium`, `high`, `xhigh`, `max`. `description`: optional, one line. |
| `rules[]` | Checked in order; the first match wins. `tier` and `when` are required; `name` is optional and shows up in explanations. |
| `review` | Changes that used any of `after_tiers` stop in the **Review** column until a review passes (`specsquad review <change> pass`, MCP `record_review`). `reviewer` is the tier whose model and effort the generated `specsquad-reviewer` agent uses. |
| `limits.max_parallel` | How many changes the next-up queue lets be in progress at once. |
| `prices.<model>` | Key is a model alias (matched against the model id) or a full id. Used only by the cost report. |

## Rule conditions (`when`)

Every condition in a rule must match (AND). Every item inside a list is an alternative (OR).

| Condition | Matches when |
|---|---|
| `text_any: [word, …]` | A word appears as a whole word, ignoring case, in the task text or its `tasks.md` section heading. |
| `paths_any: [glob, …]` | A path in backticks in the task text, or anywhere in the change's `design.md`, matches a glob. `**` must be a whole path segment; at most one `*` per segment; no braces or extglobs. |
| `delta_any: [added, modified, removed, renamed]` | The change's spec deltas include requirements of that kind. |
| `tag_any: [tag, …]` | The change is tagged, through `tags: [..]` front matter or a `Tags: a, b` line in `proposal.md`. |
| `size: { min_tasks, max_tasks, min_deltas, max_deltas }` | The change's task count and requirement-delta count are within the bounds. |

## Model and effort notes

`specsquad validate` and the editor warn about:
- **`xhigh` on Opus/Sonnet 4.6:** these models have no `xhigh`, so it runs as `high`.
- **`max`:** it may not apply outside an interactive session.
- **`inherit`:** routing will not change the model.

## Checking a change before you commit it

- In VS Code, a line at the top of `routing.yaml` says how many open tasks your unsaved edit would move. Click it to list them.
- From the CLI: `specsquad dry-run path/to/candidate.yaml`

## Starting a tier agent as the main session (verified)

Checked against Claude Code 2.1.325 on Windows on 2026-12-07, with a probe agent (`model: haiku`, `effort: low`) and print-mode runs. The dashboard Run button (in development) relies on these results.

| Flag | Behaviour |
|---|---|
| `--agent specsquad-<tier>` | Applies the agent's **model** and prompt to the main session. It does **not** apply the agent's `effort`: the session ran at the default (`medium`). |
| `--effort <level>` | Sets the session's effort. Pass the tier's effort explicitly. |
| `--session-id <uuid>` | The transcript is written to `<projects folder>/<encoded cwd>/<uuid>.jsonl`, so cost can be linked to one exact file. |
| `--` | Ends the options. Text after it, including words like `--print`, stays in the prompt. |
| `--permission-mode manual` | Overrides a project `.claude/settings.json` `permissions.defaultMode` and an agent file's `permissionMode`: in both cases the Write tool still asked for permission. The transcript records the mode as `default`. |

Without the flag, a project `defaultMode: acceptEdits` takes effect: files were written without asking. A repo can therefore weaken permission prompts through its own settings, which is why a run always passes `--permission-mode` and shows project Claude settings before it starts.
