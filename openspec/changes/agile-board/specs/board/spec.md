## ADDED Requirements
### Requirement: Every level carries a name people already know
The board SHALL label a change Epic, a tasks.md section Story and a task Task,
and SHALL keep the OpenSpec term visible beside it.

#### Scenario: someone who has used Azure DevOps or Jira opens the board
- WHEN a change is shown
- THEN it reads as an Epic, its sections read as Stories and its tasks read as
  Tasks, with the OpenSpec word shown alongside each, so the board and the
  files on disk can be recognised as the same thing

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

### Requirement: Many changes are tabs, with a home tab over all of them
The board SHALL show each change as its own tab, and SHALL open on a home tab
summarising every change.

#### Scenario: a repo with several changes
- WHEN more than one change is present
- THEN each is a tab, and the home tab lists every epic with its progress, the
  capabilities it touches and the next task waiting

#### Scenario: a repo with one change
- WHEN only one change is present
- THEN the board does not force a choice between tabs that say the same thing

#### Scenario: the specs a change would alter
- WHEN the home tab lists an epic
- THEN it names the capabilities that epic's deltas touch, so the portfolio
  shows what is being specified and not only what is being ticked
