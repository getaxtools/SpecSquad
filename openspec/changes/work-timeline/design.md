# Design

## What a time is, and where it can come from

Two sources, and no third:

1. **SpecSquad's own records.** `specsquad record` writes a `run` with a `runId`;
   `specsquad complete <runId> pass|fail` writes the matching `completed`. A
   duration is the gap between them and exists only when both do.
2. **An archive folder's date**, which is a *day* and never an instant.

Nothing else. Not a file's modification time, which a clone or a zip sets. Not a
date parsed out of `proposal.md`, which whoever opened the pull request wrote.
Not a commit date, which `GIT_COMMITTER_DATE` sets and a rebase rewrites.

A task with no records has no span at all, and the view says "not recorded"
rather than drawing a bar of zero width — which would read as work that took no
time rather than work nobody measured.

## Rules from the threat model

A design-stage review of this change produced **R11–R19**, continuing the
numbering of `finished-work`'s R1–R10, which still apply (R1 for anything the
webview names, R5 for every regex, R9 for every repo-derived map key, R10 for
the read-only promise — task 3.4 is R10 restated, not a new rule).

### R15 — a completion is believed only when it closes a start that exists, once

**Implemented** in `core/src/timing.ts` and the `complete` command.

`.specsquad/decisions.jsonl` is a committed file, so anyone who can open a pull
request can append a line to it. A completion is not authenticated and cannot
be; what makes that acceptable is that its effect is bounded to "this task shows
a duration", and that the fold refuses every way of abusing it:

- A completion naming a `runId` with no `run` record is ignored.
- A second completion for an already-finished run is ignored; the first end
  stands, so a later record cannot stretch a finished span.
- A completion stamped before its start yields **no duration**, not a negative
  one and not a zero one. Two machines' clocks disagree, and a task that
  finished before it began means the data is wrong, not that it was instant.
- A timestamp that is not a time is ignored, so no `Invalid Date` or `NaN`
  reaches the model.
- A retried task keeps its first start: a later attempt does not move the
  beginning forwards.
- The CLI refuses a malformed `runId`, an unknown one, and a second completion,
  so the ordinary path never writes a record the fold would have to reject.
- `runId` and `taskKey` both key a `Map`, never an object literal (R9): both
  come from a file anyone can edit, so `__proto__` is reachable.

### R16 — an archive date is a day, not an instant

**Implemented** in `changeSpanWithArchive`.

R7 (`isRealArchiveDate`) stays the validity gate and is not restated here. On top
of it: a date has no time of day, so promoting one to the end of a measured span
would invent the precision this change promises not to invent.

- The finish is taken as the end of that day in UTC, which is the most a date can
  honestly say, and `finishFromArchive` is set so the view can say so.
- Such a span carries **no duration**, even when a start was recorded. Mixing a
  day with an instant to get a number is the invention the proposal forbids, and
  a start later in the same day would make it negative from entirely well-formed
  inputs.
- A change has not ended while any started task is still running. Reporting the
  latest completion as the end would say a change finished while work is in
  flight.

### R17 — the webview is given no invalid geometry

Core sends already-computed numbers: each bar carries `offsetPct` and `widthPct`,
both finite and within `[0, 100]`, with `offset + width <= 100`. The webview
asserts that and drops a bar that fails rather than writing `NaN%` to
`style.width` — which CSS silently discards, making a wrong answer look like a
confident one. The webview never calls `new Date()` on a value it did not
receive pre-formatted.

### R11–R14, R18, R19 — the git lookup (section 3)

These govern section 3 only, and section 3 is **not built**. See below.

## Section 3: not built

Section 3 reads the commits that changed a task's line, via `git log -L`. The
design review demonstrated, by running it, that this specific command executes
arbitrary shell commands through git's own configuration: `-L` has to *diff* the
file to follow a line, and diffing pulls in `diff.<driver>.textconv`,
`diff.external` and the attributes machinery. A committed `.gitattributes` can
choose which of the reader's configured drivers runs and on which file.

It is closable — `--no-textconv --no-ext-diff --attributes-source=` shuts that
door, and `--git-dir` stops git walking up out of a plan folder into an
enclosing repository — but the full set of rules it needs is R11 (config
execution disabled), R12 (no repo-derived text in any argument), R13 (confined
by `--git-dir` or not run), R14 (never through a shell), R18 (bounded in output,
time, count and concurrency, lazy and cached) and R19 (one module in the repo may
import `node:child_process`, enforced by a test).

That is a lot of machinery for showing three abbreviated SHAs on a card, and it
would be SpecSquad's first child process. Sections 1, 2 and 4 are the feature;
section 3 is a nice-to-have that happens to be where the shell lives. It is
deferred to a change of its own, where it can be built against R11–R19 from the
first commit rather than hardened afterwards.

## What this change does not do

No writes outside `.specsquad/decisions.jsonl`, which is already the append-only
log SpecSquad owns. No child process. No new dependency. No network.
`openspec/` stays read-only.
