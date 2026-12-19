# Design

## Where the root comes from

One resolver, in this order:

1. `specsquad.rootPath`, if it is a non-empty string.
2. The existing workspace scan (`findOpenSpecFolder`).

The setting wins because it is the explicit answer to "which plan?" — a user
who sets it has said where the plan is, and a workspace that happens to contain
an `openspec/` folder should not override that.

## The setting is `machine` scope

`"scope": "machine"` keeps the value in user or remote settings. Of the scopes
a workspace cannot set, it is the one meant for a machine-specific value:

| scope | set by a workspace? |
|---|---|
| `machine` | no |
| `application` | no |
| `machine-overridable` | yes |
| `window` (the default when `scope` is omitted) | yes, not per folder |
| `resource`, `language-overridable` | yes, per folder too |

Two reasons it has to be stated rather than left out. `window` is the documented
default, and `window` is workspace-settable — so omitting `scope` would let any
repo point SpecSquad at a folder of its choosing by shipping a
`.vscode/settings.json`. And `machine` is documented as excluded from Settings
Sync, which is what we want for a path: a path that exists on one machine is
meaningless on another. (The docs do not say whether `application` syncs, so
that is not the reason to prefer `machine` over it; the reason is that a path is
machine-specific in fact, which is what `machine` means.)

## The session holds a path, not a `WorkspaceFolder`

`Session.folder: vscode.WorkspaceFolder` becomes `Session.root: string`, and
each use site derives `vscode.Uri.file(root)`. A chosen folder has no
`WorkspaceFolder` to hold, so the type has to go, and a single string is also
what `safeWrite`, `loadPolicy` and `planAgents` already take.

`Session.root` is sourced from `store.root` after the first successful load,
not from the setting: `ProjectStore.load` canonicalises the root, so taking it
from anywhere else leaves the session naming a folder by a different spelling
than the one being read and written. Today's copy of `folder.uri.fsPath` is
safe only because the workspace scan cannot produce an odd spelling; a chosen
path can.

## Watching an arbitrary folder

`createFileSystemWatcher` takes a `RelativePattern` with a `Uri` base and
watches any path, inside the workspace or not, since VS Code 1.64 — well under
this extension's `^1.100.0` engine, so no `fs.watch` fallback. A plain string
glob is not enough: the API documents that it "cannot be used to add more
folders for file watching", which is exactly what today's code relies on the
`WorkspaceFolder` base for.

Three documented behaviours we inherit rather than choose:

- A pattern containing `**` or path segments is watched **recursively**;
  anything simpler is non-recursive. `openspec/changes/**` is therefore
  recursive and `.specsquad/*` is not.
- Only recursive watchers honour `files.watcherExclude`; for non-recursive ones
  the exclude settings are ignored. So a user's excludes can hide plan changes
  under `openspec/changes/**` but never hide `.specsquad/*`.
- A path that does not exist is watched once it is created, and a watched path
  that is deleted suspends the watcher until it returns. Neither throws.

## Confirmation

Before a folder from outside the workspace is used for the first time, a modal
names the absolute path and says that `.specsquad/` will be created inside it.
The approval is remembered per canonical path in `context.globalState`, which a
repo cannot write — workspace state would let a repo pre-approve a folder for
itself.

## Rules from the threat model

1. **The setting is read from `globalValue` only.** `machine` scope already stops
   a workspace writing the key, but the scope governs where VS Code accepts a
   value, not what `get()` returns, and the documented definition of `machine`
   allows remote settings too. `inspect('rootPath').globalValue` means a
   workspace-level key is ignored even if one ever appears.
2. **Validate before building anything.** `assertRealRoot` runs before
   `new ProjectStore`, before `registerPolicyEditor` and before any watcher, and
   every one of them gets the canonical path it returns.
3. **Approval is per canonical path, in `globalState`.** Not `workspaceState`,
   which is per workspace, and not a file in either repo. The canonical path is
   the key because that is the folder read and written: approving a link's name
   would survive the link being retargeted.
4. **Whether a folder is "outside the workspace" is decided after resolution.**
   Measured: a junction at `<workspace>\link\plans` compares as inside the
   workspace while really living anywhere on disk, so checking the path as given
   would skip the confirmation for exactly the folder that most needs it.
5. **A path that does not render as itself is refused, not shown.**
   `assertSafeRoot` rejects control characters but accepts a right-to-left
   override, zero-width space, soft hyphen and BOM — verified. Such a path would
   make the modal name a different folder than the one used, so the host refuses
   it rather than displaying a cleaned-up version.
6. **No path in a non-modal notification.** A modal's `detail` is plain text; a
   notification renders markdown, including `command:` URIs. The confirmation is
   modal, the status-bar tooltip is a plain string, and failures send the path to
   the output channel, which is what `reportError` already did.
7. **One session, disposable.** Watchers, the batcher and the policy editor used
   to go on `context.subscriptions`, which only drains at deactivate, so each
   folder switch leaked a watcher still reporting paths relative to the old root.
8. **Nothing is asked at activation.** `onStartupFinished` means the extension
   loads in every window; a modal there would interrupt windows that have nothing
   to do with SpecSquad. An unapproved folder simply stays unopened.

### Reviewed and not adopted

- **Rebasing watcher events through a containment check.** The claim was that a
  symlinked subtree inside the root lets `path.relative` produce a `../…` path
  that reaches `reloadChange`. Tested against the built code: `classifyPath`
  keeps only the first segment after `openspec/changes/`, so every `../` form
  returns `kind: 'none'` and is dropped, and `openspec/changes/a/../../../evil`
  classifies as `openspec/changes/a`. The escape does not exist.
- **Treating `devcontainer.json` as a path to this setting.** The documentation
  says devcontainer `settings` land in "the container specific settings file" and
  never states that these are machine-scoped, so the chain is unproven. Rule 1
  covers it anyway, which is why it is written as a defence rather than a fix.
- **Rewriting `policyEditor.ts`'s policy-file comparison.** It normalises and
  case-folds, which is wrong in principle on a case-sensitive filesystem, but it
  is pre-existing and unrelated to the chosen folder: the root it compares
  against is now canonical, which narrows rather than widens what matches.
