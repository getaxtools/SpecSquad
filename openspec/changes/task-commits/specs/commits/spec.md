## ADDED Requirements
### Requirement: A task can show the commits that changed it
SpecSquad SHALL be able to report the commits that changed a task's line in
`tasks.md`, and SHALL say plainly when it did not look rather than reporting
none.

#### Scenario: a task with commits
- WHEN a task's line has been changed by commits in the plan folder's own
  repository
- THEN those commits are reported, shortened, with invisible characters stripped
  from their text

#### Scenario: a task with no commits
- WHEN no commit has touched the line
- THEN the task says so, which is different from saying the lookup did not run

#### Scenario: no repository, or no git
- WHEN the plan folder is not a git repository, or git is absent
- THEN SpecSquad says so once and runs no process per task

### Requirement: Git never runs with its own configuration able to execute
A git invocation SHALL disable every configuration key git can execute, and SHALL
NOT inherit the host environment.

#### Scenario: a repository that configures a diff driver
- WHEN a committed `.gitattributes` assigns a diff driver to `tasks.md`
- THEN following a line in that file executes no driver command

#### Scenario: a repository that configures a filesystem monitor
- WHEN a repository's own config sets a command for `core.fsmonitor`
- THEN no git invocation executes it

### Requirement: No repository text reaches a git argument
Every git argument SHALL be built from a validated integer or a fixed literal.

#### Scenario: a line number that is not a line number
- WHEN a lookup is asked for a line that is zero, negative, fractional or beyond
  the range
- THEN no process is started at all

#### Scenario: a change folder that is not one path segment
- WHEN a change folder's name contains a separator, a colon, a NUL or a leading
  dash
- THEN that task gets no lookup, and the reason is reported

### Requirement: Git is confined to the plan folder
A git invocation SHALL name the repository explicitly, and SHALL NOT discover one
by walking upward.

#### Scenario: a plan folder inside another repository
- WHEN the plan folder is not itself a repository but sits inside one
- THEN no commit from the enclosing repository is reported

#### Scenario: a .git that is a file or a link
- WHEN `.git` is not a real directory
- THEN no history is reported and no process is started

### Requirement: The lookup is bounded and cannot stall the board
A lookup SHALL be bounded in commits, output bytes, time and concurrency, and
SHALL be performed only for work the user asked to see.

#### Scenario: a long history
- WHEN a repository's history is long or its output large
- THEN the lookup is cut at its limit, the child is stopped, and the count that
  was not shown is named

#### Scenario: a board refresh
- WHEN the board refreshes
- THEN no lookup runs for a task nobody expanded, and a repeat at the same commit
  re-uses what was already found
