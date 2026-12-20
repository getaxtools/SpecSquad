## ADDED Requirements
### Requirement: The user chooses the vocabulary
The board SHALL name each level in a vocabulary the user picks — Azure DevOps,
Jira or OpenSpec's own — and SHALL ask once rather than assume.

#### Scenario: a user who has never set it
- WHEN the board is opened for the first time
- THEN the user is asked which of the three they know, and the answer is kept
  as a setting rather than asked again

#### Scenario: changing it later
- WHEN the setting changes
- THEN every label on the board follows, without a reload and without touching
  anything on disk outside the setting itself

#### Scenario: a vocabulary this version does not know
- WHEN the setting holds a value that is not one of the three
- THEN the board falls back to OpenSpec's own words rather than showing blanks

### Requirement: OpenSpec's own words stay visible
Whatever vocabulary is chosen, the board SHALL keep OpenSpec's term beside it.

#### Scenario: a level is labelled
- WHEN a change, a section or a task is shown under a chosen vocabulary
- THEN OpenSpec's own word is shown with it, so the board and the files on disk
  can be recognised as the same thing, and so the chosen words teach the format
  rather than hiding it

#### Scenario: a capability is an area, not a level
- WHEN a change touches a capability
- THEN the capability is shown as the area the work belongs to, and tasks are
  not nested beneath it, because a change's deltas and its tasks are parallel
  trees and the nesting would lead nowhere

### Requirement: Finished work reads as finished
A story SHALL carry a status derived from its own tasks, so that completed work
inside an unfinished epic is not drawn as struck-out rows under In progress.

#### Scenario: every task in a section is done
- WHEN all of a section's tasks are ticked and the change still has unticked
  tasks elsewhere
- THEN that section reads as Done, with its own count, rather than as struck
  text inside In progress

#### Scenario: a section partly done
- WHEN some of a section's tasks are ticked
- THEN the section reads as In progress and shows how many of how many

#### Scenario: the epic's own status is unchanged
- WHEN a story's status is derived
- THEN the change's status, the queue and every count elsewhere are unaffected,
  because the derivation is for display and writes nothing

### Requirement: A story can be opened on its own
The board SHALL let a story be opened as a view of its own, showing only that
story's tasks, with a way back to the change and to the whole plan.

#### Scenario: focusing on one story
- WHEN a story is opened from a change
- THEN only its tasks are shown, so a long change does not have to be read to
  work on one part of it

#### Scenario: finding the way back
- WHEN a story is open on its own
- THEN the change and the whole plan are both one click away, and the trail
  says which change the story belongs to

### Requirement: A focused story shows its tasks as a board
A story's own view SHALL arrange its tasks in columns by state, named in the
chosen vocabulary.

#### Scenario: the columns
- WHEN a story is open on its own
- THEN its tasks appear in three columns: not started, started, and done, named
  in whichever vocabulary is in force

#### Scenario: what counts as started
- WHEN a task has been dispatched but its checkbox is not ticked
- THEN it shows as started, because a run record is the only per-task evidence
  that work began

#### Scenario: why there is no review column
- WHEN a change is awaiting review
- THEN no per-task review column is shown, because the review record is kept
  per change and not per task, and a column that moved every task at once would
  name a state the data does not hold

#### Scenario: an empty column says why
- WHEN no task is in a column
- THEN the column says what would put one there, rather than appearing broken

#### Scenario: every task is in exactly one column
- WHEN a story is shown as a board
- THEN each of its tasks appears once, and the columns together account for all
  of them

### Requirement: Many changes are tabs, over a view of all of them
The board SHALL show each change as its own tab, and SHALL open on the view
that summarises every change.

#### Scenario: a repo with several changes
- WHEN more than one change is present
- THEN each is a tab, and the board it opens on lists every epic with its
  progress, the capabilities it touches and the next task waiting

#### Scenario: the board itself is that view
- WHEN the board is opened
- THEN the summary and the columns already over every change are what it opens
  on, rather than a second view beside them that would hold the same thing

#### Scenario: a repo with one change
- WHEN only one change is present
- THEN the board does not force a choice between tabs that say the same thing

#### Scenario: the specs a change would alter
- WHEN the home tab lists an epic
- THEN it names the capabilities that epic's deltas touch, so the portfolio
  shows what is being specified and not only what is being ticked
