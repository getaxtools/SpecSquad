## ADDED Requirements
### Requirement: Finished work has a place of its own
Completed and archived changes SHALL be shown in a view separate from the
board, so the board holds work in flight and finished work is still reachable.

#### Scenario: a repo with completed changes
- WHEN changes are done or archived
- THEN they are listed in the finished view, newest first, with their task
  counts and the capability they touched

#### Scenario: a repo that keeps no archive folders
- WHEN finished work is recorded in git history rather than as archive folders,
  as this repo does
- THEN changes that are done but not archived still appear, so the view is not
  empty for a repo that never archives

#### Scenario: the board is left to work in flight
- WHEN the finished view exists
- THEN the board shows active columns, and finished work is no longer a column
  hidden behind a toggle

### Requirement: Finished work is counted
The dashboard counts SHALL include finished work rather than silently omitting
it.

#### Scenario: archived changes and the totals
- WHEN a change is archived
- THEN it is counted as finished, and the totals say how many changes the repo
  has rather than only how many are open

### Requirement: Capabilities and their requirements are shown
The extension SHALL show, per capability, the requirements specified in
`openspec/specs/` and the deltas the open changes propose against them.

#### Scenario: a capability with merged requirements
- WHEN `openspec/specs/<capability>/spec.md` holds requirements
- THEN the capability lists them, and each can be opened at its source

#### Scenario: a capability an open change would alter
- WHEN an open change has a delta for a capability
- THEN the capability shows what that change would add, modify, remove or
  rename, and which change proposes it

#### Scenario: a repo with no merged specs yet
- WHEN `openspec/specs/` holds no requirements, as in a repo whose specs are
  all still in open changes
- THEN the view says so plainly and still lists the deltas the changes propose,
  rather than showing an empty pane

### Requirement: Both views are read-only
Neither view SHALL write to `openspec/`.

#### Scenario: what the views may do
- WHEN the finished view or the capability view is open
- THEN it reads the parsed project and opens files in the editor, and makes no
  write of its own, so the read-only promise over `openspec/` holds
