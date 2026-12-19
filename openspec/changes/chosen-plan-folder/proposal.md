---
tags: [vscode, security]
---
# Load the plan from a folder of the user's choice

## Why
The extension only finds a plan inside the open workspace:
`findOpenSpecFolder()` loops `workspace.workspaceFolders` and stats
`<folder>/openspec`. That assumes the plans live beside the code, and often
they do not — the code is open in VS Code while the OpenSpec repo is a separate
checkout. Today the only way to see that plan is to open its folder as a second
workspace folder, which puts an unrelated tree in the file explorer and in
every search.

## What changes
A `specsquad.rootPath` setting and an "Open Plan Folder…" command let the user
name any folder; the dashboard, the trees, the watcher and the writes all use
it. The workspace scan stays as the fallback, so a repo that keeps its plans
beside its code needs no setting.

Core needs nothing: it already takes a root as an argument and already refuses
a bad one on both the read and the write path (`assertSafeRoot` /
`assertRealRoot`). The work is in the extension, which has a `WorkspaceFolder`
baked into the session.

## What this does not do
No multi-root support: one plan folder at a time. Two plans open at once would
need a root per view, per tree and per status bar item, and nobody has asked.
