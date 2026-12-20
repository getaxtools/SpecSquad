## 1. Capture the end
- [ ] 1.1 Add a completion record kind, joined on the existing `runId`
- [ ] 1.2 Add the CLI command that writes it, with the outcome
- [ ] 1.3 Fold starts and completions into a duration per task
- [ ] 1.4 Leave a start with no completion as started, with no invented end

## 2. Derive the spans
- [ ] 2.1 Derive a change's span from its tasks' records
- [ ] 2.2 Use an archived folder's date as a finish when no records exist, and
      say the start is not recorded
- [ ] 2.3 Expose the spans on the parsed model, beside the existing routing

## 3. Commits
- [ ] 3.1 Find the commits that changed a task's line in `tasks.md`
- [ ] 3.2 Show them shortened on the task, and say so when there are none
- [ ] 3.3 Bound the lookup, so a long history does not stall the board
- [ ] 3.4 Keep it read-only: no write, and no commit of our own

## 4. Show it
- [ ] 4.1 Draw a timeline per epic, with its stories and tasks
- [ ] 4.2 Put started, closed and duration on a task card
- [ ] 4.3 Say plainly when a repo has recorded nothing, and draw no bars
- [ ] 4.4 List unrecorded work as unrecorded rather than hiding it

## 5. Prove it
- [ ] 5.1 Test that a start and completion give a duration, and a lone start
      does not
- [ ] 5.2 Test a change spanning earliest start to latest completion
- [ ] 5.3 Test a repo with no decisions log renders an explanation, not a chart
- [ ] 5.4 Test that recording a completion writes only under `.specsquad/`
- [ ] 5.5 Test that a task with no commit says so, and that the lookup is bounded
- [ ] 5.6 Test that a card with no timing says not recorded, never a blank date
