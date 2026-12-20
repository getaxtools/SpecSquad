---
tags: [core, vscode, security]
---
# Show the commits that touched a task

## Why
`work-timeline` records when a task started and finished. A commit is the other
half of the answer, and a better-behaved one: "these commits changed this task's
line" stays true under a rebase, where "this finished at 14:32 on Tuesday" does
not.

This was section 3 of `work-timeline`. It was split out because it is the only
part of that change that spawns a process, and it needs more care than the rest
of the change put together.

## Why it is its own change
A design review of `work-timeline` ran `git log -L` against a hostile fixture and
got arbitrary command execution. Following a line means diffing the file, and
diffing pulls in `diff.<driver>.textconv`, `diff.external` and the attributes
machinery — so a committed `.gitattributes` chooses which of the reader's own
configured drivers runs, and on which file. A repo-local `core.fsmonitor` fires
on any index-refreshing command.

It is closable. `--no-textconv --no-ext-diff --attributes-source=` shuts that
door, and `--git-dir` stops git walking upward out of a plan folder into whatever
repository encloses it. But the closure is the feature here, not an afterthought,
and it deserves a change where the rules land in the first commit.

## What changes
One module may spawn a process. It runs git with its own configuration disabled,
confined to the plan root, bounded in output, time, count and concurrency, lazy
and cached. Given a task, it answers with the commits that changed its line in
`tasks.md`, or says it did not look.

## What this does not do
No dates from git: `work-timeline` already settled that a commit date is rewritten
by a rebase and set by an environment variable, so every date on the timeline
comes from SpecSquad's own records or an archive folder's name.

No writes, no network, no new dependency. `openspec/` stays read-only.
