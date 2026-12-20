## ADDED Requirements
### Requirement: A change shows its sections
The board SHALL group a change's tasks by the section they are written under in
`tasks.md`, with a per-section done count.

#### Scenario: a change with named sections
- WHEN a change's `tasks.md` groups tasks under headings
- THEN each heading is a collapsible group showing its own done count, in the
  order the file writes them

#### Scenario: a finished section is out of the way by default
- WHEN every task in a section is done
- THEN the section starts collapsed, so a long change can be read without
  scrolling past work that is finished

#### Scenario: a change whose tasks have no section
- WHEN `tasks.md` has no headings
- THEN the tasks are listed as they are today, with no empty group

### Requirement: In progress is ordered and bounded
The In progress column SHALL order changes by how close they are to done,
nearest first, and SHALL collapse the remainder past a threshold.

#### Scenario: many changes in progress
- WHEN more changes are in progress than the column shows
- THEN the nearest to done are shown and the rest are behind one "show more"
  control, so the column does not grow without bound

#### Scenario: order does not depend on the folder name
- WHEN two changes are in progress at different completion
- THEN the further along is listed first, whatever the change ids sort as

### Requirement: Neglected work is visible without changing its status
A change whose `tasks.md` has not changed for longer than a threshold SHALL be
marked stalled on the board, and SHALL keep the status its tasks give it.

#### Scenario: a change nobody has touched
- WHEN a change is in progress and its `tasks.md` mtime is older than the
  threshold
- THEN the card shows a stalled badge with how long it has been idle

#### Scenario: stalled work is still offered and still counted
- WHEN a change is stalled
- THEN its status stays `in_progress`, it is still offered by the queue, and
  the counts on the dashboard are unchanged, because its tasks are not ticked

#### Scenario: touching the file clears it
- WHEN a stalled change's `tasks.md` is edited
- THEN the badge goes on the next read, with no separate state to reset

### Requirement: Reading the plan never writes to it
Deciding what is stalled SHALL read file metadata only.

#### Scenario: what the staleness check may do
- WHEN the board decides whether a change is stalled
- THEN it reads the mtime of `tasks.md` and runs no child process and writes
  no file, so the read-only promise over `openspec/` holds
