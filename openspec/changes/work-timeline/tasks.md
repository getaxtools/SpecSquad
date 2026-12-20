## 1. Capture the end
- [x] 1.1 Add a completion record kind, joined on the existing `runId`
- [x] 1.2 Add the CLI command that writes it, with the outcome
- [x] 1.3 Fold starts and completions into a duration per task
- [x] 1.4 Leave a start with no completion as started, with no invented end

## 2. Derive the spans
- [x] 2.1 Derive a change's span from its tasks' records
- [x] 2.2 Use an archived folder's date as a finish when no records exist, and
      say the start is not recorded
- [x] 2.3 Expose the spans on the parsed model, beside the existing routing

## 3. Commits

Moved to `task-commits`, its own change. A design review demonstrated that
`git log -L` executes shell commands through git's own configuration, because
following a line means diffing the file, which pulls in `textconv` and the
attributes machinery. It is closable, but needs six rules (R11-R14, R18, R19)
and would be SpecSquad's first child process. See `design.md`.

- [x] 3.1 Decide whether to read commits at all, and record why

## 4. Show it
- [x] 4.1 Draw a timeline per epic, with its stories and tasks
- [x] 4.2 Put started, closed and duration on a task card
- [x] 4.3 Say plainly when a repo has recorded nothing, and draw no bars
- [x] 4.4 List unrecorded work as unrecorded rather than hiding it

## 5. Prove it
- [x] 5.1 Test that a start and completion give a duration, and a lone start
      does not
- [x] 5.2 Test a change spanning earliest start to latest completion
- [x] 5.3 Test a repo with no decisions log renders an explanation, not a chart
- [x] 5.4 Test that recording a completion writes only under `.specsquad/`
- [x] 5.5 Moved with section 3, split into the lookup's own tests
- [x] 5.6 Test that a card with no timing says not recorded, never a blank date

## 6. Rules from the threat model

- [x] 6.1 Ignore a completion whose run was never recorded (R15)
- [x] 6.2 Let the first completion stand; ignore a replay (R15)
- [x] 6.3 Give no duration, never a negative one, when a completion precedes its
      start (R15)
- [x] 6.4 Ignore a timestamp that is not a time, so no NaN reaches the model (R15)
- [x] 6.5 Keep a retried task's first start (R15)
- [x] 6.6 Refuse a malformed, unknown or already-completed runId at the CLI (R15)
- [x] 6.7 Never mix an archive day with an instant to make a duration (R16)
- [x] 6.8 Send only finite bar geometry within 0-100, and assert it in the
      webview (R17)
- [x] 6.9 Accept only the UTC ISO form as a record's timestamp, so a committed
      log cannot name an instant that squeezes every real bar to nothing (R20)
- [x] 6.10 Close a change only when every one of its tasks has a completion, so
      a change never reads closed above an open story (R21)
