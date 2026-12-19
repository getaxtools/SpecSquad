## 1. Decouple the session from the workspace
- [x] 1.1 Replace `Session.folder: WorkspaceFolder` with a single root string
- [x] 1.2 Source `Session.root` from `store.root` after the first load, so the
      session names the folder by the spelling that is read and written
- [x] 1.3 Derive `Uri.file(root)` at each use site (openPolicy, generateAgents,
      openTask, the watcher)
- [x] 1.4 Give the session a `dispose()`, so switching folders does not leak a
      watcher that keeps reporting the old root

## 2. Choose the folder
- [x] 2.1 Add `specsquad.rootPath`, `scope: "machine"`, read from `globalValue`
- [x] 2.2 Add the "Open Plan Folder…" command with a folder picker
- [x] 2.3 Resolve the root: setting first, then the workspace scan
- [x] 2.4 Reload when the setting changes, without reloading the window
- [x] 2.5 Add a welcome-view link, so the folder can be chosen without the
      command palette
- [x] 2.6 Activate on startup as well, so a chosen folder loads without a click
- [x] 2.7 Serialise `open`, so simultaneous watcher events start one session

## 3. Say where writes will go
- [x] 3.1 Confirm a folder from outside the workspace before first use, naming
      the absolute path and that `.specsquad/` will be created there
- [x] 3.2 Remember the approval per canonical path in `globalState`
- [x] 3.3 Decide "outside the workspace" on the resolved path, so a junction in
      the workspace cannot skip the question
- [x] 3.4 Refuse a path containing invisible or direction characters
- [x] 3.5 Show the full path on the board and in the status-bar tooltip

## 4. Prove it
- [x] 4.1 Unit-test the resolver: setting wins, blank falls back, bad shape is
      refused with a readable reason
- [x] 4.2 Test that the approval is keyed by the canonical path and stored in
      `globalState`, never `workspaceState`
- [x] 4.3 Mutation-test every new guard (12 of 12 caught)
- [ ] 4.4 Manual F5 check: a plan folder outside the workspace loads, watches
      and writes (no automated test drives a real VS Code watcher)
