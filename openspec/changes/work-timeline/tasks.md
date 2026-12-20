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

## 3. Show it
- [ ] 3.1 Draw a timeline per epic, with its stories and tasks
- [ ] 3.2 Say plainly when a repo has recorded nothing, and draw no bars
- [ ] 3.3 List unrecorded work as unrecorded rather than hiding it

## 4. Prove it
- [ ] 4.1 Test that a start and completion give a duration, and a lone start
      does not
- [ ] 4.2 Test a change spanning earliest start to latest completion
- [ ] 4.3 Test a repo with no decisions log renders an explanation, not a chart
- [ ] 4.4 Test that recording a completion writes only under `.specsquad/`
