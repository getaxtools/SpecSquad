## ADDED Requirements
### Requirement: A run records when it ended, not only when it began
The decisions log SHALL accept a completion record carrying the time and the
outcome, joined to its start by the run id already written.

#### Scenario: a task is dispatched and finishes
- WHEN a run is recorded and later completed
- THEN both records share one run id, and the task has a start, an end and a
  duration

#### Scenario: a run that never completes
- WHEN a start has no matching completion
- THEN the task reads as started and unfinished, and no end time is invented

### Requirement: An epic's span comes from the work inside it
A change's start and finish SHALL be derived from its tasks' records.

#### Scenario: a change with recorded work
- WHEN its tasks carry start and completion records
- THEN the change spans the earliest start to the latest completion

#### Scenario: an archived change with no records
- WHEN a change was archived before timing was recorded
- THEN its archive date is shown as the finish and the start reads as not
  recorded, rather than being guessed from the folder date

### Requirement: Work with no records says so
The timeline SHALL distinguish work that took no time from work whose time was
never captured.

#### Scenario: a repo with no decisions log
- WHEN no `.specsquad/decisions.jsonl` exists, as in a repo that has never run
  a task through SpecSquad
- THEN the timeline explains that nothing has been recorded yet, and draws no
  bars, rather than rendering an empty chart that looks like instant work

#### Scenario: a repo adopting this mid-flight
- WHEN some tasks predate the recording and others do not
- THEN only the recorded ones are drawn, and the unrecorded ones are listed as
  not recorded

### Requirement: A task card carries its own dates
Where a task's timing is known, the board SHALL show it on the task itself.

#### Scenario: a task that is done
- WHEN a task has a start and a completion
- THEN its card shows when it started, when it closed, and how long it took

#### Scenario: a task in flight
- WHEN a task has a start and no completion
- THEN its card shows when it started and does not imply an end

#### Scenario: a task with nothing recorded
- WHEN a task has no records
- THEN its card says the time was not recorded, rather than showing a blank or
  a guessed date

### Requirement: A task names the commits that closed it
The board SHALL show which commits ticked a task, where that can be determined.

#### Scenario: a task ticked by a commit
- WHEN a commit changed the line in `tasks.md` that holds a task
- THEN that commit is named on the task, shortened, so the work can be found in
  history

#### Scenario: a task no commit explains
- WHEN no commit can be tied to a task, because the tick was never committed or
  history was rewritten
- THEN the task says no commit is linked, and none is invented

#### Scenario: reading history costs nothing in the plan
- WHEN commits are looked up
- THEN `openspec/` is only read, and the lookup is bounded so a long history
  does not stall the board

### Requirement: Timing is never written to the plan
Recording when work happened SHALL write only to `.specsquad/`.

#### Scenario: where a completion record goes
- WHEN a completion is recorded
- THEN it is appended to `.specsquad/decisions.jsonl` through the existing
  write path, and no file under `openspec/` is touched
