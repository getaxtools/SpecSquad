---
tags: [core, vscode, ux]
---
# Record when work started and finished, then show it

## Why
Nothing in SpecSquad knows when anything happened.

A tick in `tasks.md` is a boolean: the file records that a task is done and not
when it was done. `Task` carries no timestamp. The decisions log has a `ts` on
every record, but a `run` record is written when a task is dispatched, and there
is no record written when it finishes — so even where runs exist there is a
start and no end, and no duration. The only real dates in the format are the
`YYYY-MM-DD-` prefix on an archived change folder, which exists once per change
and only after archiving.

So a timeline cannot be drawn from what is stored today. It needs the data to be
captured first.

## What changes
A run gains an end: `specsquad record` keeps marking the start, and a matching
completion record carries the outcome and the time, joined on the existing
`runId`. From a start and an end, a task has a duration.

A change's own span is derived from its tasks: first start to last completion.

The board then shows a timeline per epic, with its stories and tasks on it.

## What this does not do
No invented dates. Work finished before this change was recorded leaves no
trace, and the timeline says so rather than guessing: an epic with no records
reads as "not recorded" and is not drawn as if it took no time.

Nothing is mined from git. Reading history would need a child process per file
and would still be wrong wherever commits were squashed or rebased, so a tick's
date would look precise while being an artifact of how the repo was maintained.

No writes to `openspec/`. Timing goes in `.specsquad/decisions.jsonl`, which is
already the append-only log SpecSquad owns.
