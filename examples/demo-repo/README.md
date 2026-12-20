# Demo repo

A plan folder with enough in it to show every SpecSquad view at once. Open it
with **Run SpecSquad extension (demo repo)** (F5), or point the CLI at it:

```
node packages/cli/dist/index.js --cwd examples/demo-repo list
```

It is not a test fixture. `packages/core/test/fixtures/basic` is the fixture the
tests read, and changing it breaks them; change this one freely.

## What it holds, and which view each part fills

- **Board** — five active changes, one in every status: two in progress
  (`add-sso`, `invoice-pdf`), one ready (`search-filters`), one proposed with no
  tasks yet (`dark-mode`), and one done but not archived (`rate-limit-login`).
- **Finished** — four archived changes across three dates, so the view has more
  than one dated group, plus the done-but-unarchived change that carries no date.
- **Specs** — three merged capabilities in `openspec/specs/` (`auth`, `billing`,
  `search`) with their requirements, and deltas from the open changes: `add-sso`
  adds a requirement to `auth` and modifies another, `invoice-pdf` modifies one
  in `billing`.
- **Timeline** — `.specsquad/decisions.jsonl` holds runs and completions across
  five days, including a task that failed and was retried (`1.3 Verify a SAML
  assertion`), two tasks still running with no end, and archived changes whose
  only date is their folder name, which the view reports as a day with the start
  not recorded.
- **Tiers** — `.specsquad/routing.yaml` routes on the words in a task, so
  migrations and anything touching money land on `heavy`, token and certificate
  work on `critical`, and copy on `light`.

## Changing it

The timestamps are fixed, not relative to today, so the Timeline looks the same
whenever you open it. To add more, use the CLI rather than editing the log by
hand — `specsquad complete <runId> pass|fail` closes a run, and SpecSquad only
reads a timestamp written as UTC ISO (`2026-12-15T09:10:00.000Z`).
