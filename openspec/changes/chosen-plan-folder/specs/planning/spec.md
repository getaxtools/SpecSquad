## ADDED Requirements
### Requirement: The plan folder can be chosen
The extension SHALL read the plan from a folder the user names, so a plan that
lives outside the open workspace can be shown without adding it as a second
workspace folder.

#### Scenario: a named folder wins over a workspace that has its own plan
- WHEN `specsquad.rootPath` names a folder holding `openspec/`
- AND the open workspace also holds an `openspec/` folder
- THEN the dashboard, the trees, the watcher and the writes all use the named
  folder

#### Scenario: no setting falls back to the workspace
- WHEN `specsquad.rootPath` is blank, which is its default and what clearing it
  leaves
- THEN the workspace scan decides, so a repo keeping its plans beside its code
  needs no setting

#### Scenario: a setting of the wrong shape is reported, not crashed on
- WHEN `specsquad.rootPath` holds a value the path guard refuses
- THEN no plan is loaded, and the reason is shown to the user when they changed
  the setting or picked the folder, or written to the output channel at
  startup, so a stale setting does not raise an error in a window opened for
  something else

### Requirement: A workspace cannot choose the folder for the user
`specsquad.rootPath` SHALL be declared at `machine` scope and read from its
global value only, so that opening a repo cannot point SpecSquad at a folder of
that repo's choosing.

#### Scenario: a repo ships a workspace-level setting
- WHEN a repo's `.vscode/settings.json` sets `specsquad.rootPath`
- THEN the value is ignored and the resolver behaves as if it were unset

### Requirement: Writing outside the workspace is confirmed once
Before a folder from outside the workspace is read or written for the first
time, the extension SHALL confirm it in a modal naming the absolute path and
stating that `.specsquad/` will be created inside it.

#### Scenario: the approval is remembered per canonical path
- WHEN the user approves a folder
- THEN the approval is stored in `globalState`, keyed by the canonical path, so
  a repo cannot pre-approve a folder for itself and retargeting a link does not
  inherit the approval

#### Scenario: a junction inside the workspace is still confirmed
- WHEN the chosen path is a junction at `<workspace>/link/plans` that resolves
  outside the workspace
- THEN "outside the workspace" is decided on the resolved path, so the
  confirmation is still asked

#### Scenario: a folder in the workspace is not asked about
- WHEN the folder is one of the open workspace folders, or inside one
- THEN it is used without a confirmation, because opening the workspace was
  itself the act of pointing the editor at it

#### Scenario: nothing is asked at activation
- WHEN the extension activates on startup and the chosen folder is not approved
- THEN no modal appears and the folder simply stays unopened

### Requirement: A path that does not render as itself is refused
The extension SHALL refuse a plan folder from outside the workspace whose path
contains invisible or direction-changing characters, rather than displaying a
cleaned-up version of it.

#### Scenario: a right-to-left override in the path
- WHEN the chosen path resolves outside the workspace and contains an invisible
  or direction-changing character, such as a right-to-left override,
  zero-width space, soft hyphen or BOM
- THEN the folder is refused, because a modal naming it would show a different
  folder than the one read and written

#### Scenario: a workspace folder whose own name has such a character
- WHEN the folder is inside the workspace
- THEN it is used, because the user chose it by opening it and it is shown by
  name rather than as a confirmed path

### Requirement: Switching folders leaks nothing
Each loaded plan SHALL be disposable, so that switching folders tears down the
watcher, the batcher and the policy editor of the folder being left.

#### Scenario: the setting changes while a plan is open
- WHEN `specsquad.rootPath` changes
- THEN the open plan is disposed and the new folder is loaded, without
  reloading the window and without a watcher still reporting the old root

#### Scenario: two watcher events arrive together
- WHEN watcher events arrive at the same time
- THEN opening is serialised, so one plan is loaded rather than one per event
