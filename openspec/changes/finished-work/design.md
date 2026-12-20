# Design

## Why a finished view rather than two more columns

The board is a horizontal scroll. Ending it in `Done` and `Archived` puts
finished work where a user has to scroll past everything they came to read, and
still answers "when did this finish?" with nothing at all. So finished work gets
a view, and the board keeps only the statuses that mean work in flight.

`FINISHED_STATUSES` in `webview/board.ts` names the two the board drops. They are
still in the model and still in `COLUMNS`: the Tasks view and every count read
them, and removing them from the model would be a change to what SpecSquad
knows, not to what it draws.

## What a finish date is, and what it is not

`archivedAt` comes from the archive folder name and from nowhere else.

A change that is done but never archived carries **no date**, and the view says
"No date recorded" rather than inventing one. OpenSpec records that a task is
ticked and never when it was ticked: `tasks.md` has no timestamps, and a
`decisions.jsonl` record marks a dispatch rather than a completion. The three
sources that could be mined are all worse than silence:

- **file mtime** — a clone or a zip sets it, so it reports when the repo was
  copied, not when the work finished.
- **a date in `proposal.md` or `tasks.md`** — written by whoever opened the pull
  request, with nothing checking it.
- **git commit date** — `GIT_COMMITTER_DATE` is attacker-settable, a squash or
  rebase rewrites it, and reading it costs a child process per change.

So: no date is shown unless an archive folder recorded one. `work-timeline` is
the change that captures dates going forward, which is the honest fix.

## What the Specs view counts as proposed

A capability's "proposed" list holds the deltas of **open** changes only. An
archived change's deltas are already merged into the spec that is being read, so
showing them as proposed would say finished work is still pending.

A capability an open change proposes that has no merged spec yet is listed too,
marked **Proposed**, with no link: there is no `openspec/specs/<name>/spec.md` to
open. Without it a brand-new capability would be invisible until its change was
archived, in the one view meant to say what the system does. This repo is that
case — it has no merged specs at all.

Those names come from a change's own `specs/<name>` folder, which `loadSpecs`
never sees, so they are not covered by R2's check. `resolveCapabilityTarget`
re-runs `isCapabilityName` on whatever it finds on the model rather than trusting
where the name came from.

## Rules from the threat model

Rules **R1** through **R10** come from a design-stage review of this change. R7
is implemented here; the rest govern section 3, which is not yet written.

### R1 — the webview never names a path (section 3.2)

A capability is identified to the host by an exact-match lookup against the
capability list the host last sent, never by joining a string from the message.
`resolveOpenTarget` gains a `capability` target kind whose lookup is against the
current model; a message naming a capability the model does not list is dropped.
The `isPathInside(root, abs)` check in `BoardPanel.onOpen` stays a backstop and
is never the primary control.

This is the one rule that preserves a promise rather than hardening an
implementation. "The webview can only ask the host for allow-listed actions"
becomes "the webview can ask the host to open any file under the plan root" the
moment a path is accepted from a message.

### R2 — a capability name is one path segment or it is not a capability

At parse time, skip and warn for any directory name where
`path.basename(name) !== name`, or that is `.` or `..`, or contains `/`, `\`,
`:` or a NUL, or is a Windows reserved device name (`CON`, `PRN`, `AUX`, `NUL`,
`COM1`–`COM9`, `LPT1`–`LPT9`, with or without an extension).

### R3 — the specs walker refuses links, like `repo.ts` already does

Directories come from `readdir(dir, { withFileTypes: true })` filtered on
`isDirectory()`; files are opened only after `lstat` and `isFile()`. Not
`fs.stat`, not `readdir(recursive: true)`, not a glob library, not
`vscode.workspace.findFiles` — each of those follows a symlink or a Windows
junction, which would let a committed link render `~/.ssh/id_ed25519` as a list
of requirements. Reuse `listDirs` and `readIfExists` rather than copying them.

### R4 — the specs tree is bounded in three dimensions

`MAX_CAPABILITIES` (500), `MAX_SPEC_DEPTH` (2 — `specs/<cap>/spec.md` and no
deeper), `MAX_REQUIREMENTS_PER_CAPABILITY` (500), with `MAX_FILE_BYTES` still
applying per file. `openspec/specs/` is advertised as everything the system
does, so it is the biggest tree in the repo and the only one not bounded by how
people work. Exceeding a limit truncates and warns with a count; it never throws
and never shows a short list as if it were complete. The webview gets a
`MAX_REQUIREMENTS_SENT` cap mirroring `MAX_TASKS_SENT`.

### R5 — one unbounded quantifier per regex, and trimming is imperative

No pattern may place two or more quantifiers adjacently over the same input:
`\s+(.*?)\s*$` is forbidden. Capture greedily to end of line and trim with a
hand-written helper, as `trimHeading` does in `openspec/tasks.ts` — that exact
shape stalled the task parser on a long line of hashes and was fixed the same
way. Each regex carries a comment saying why it is linear.

### R6 — a capability name is cleaned once, in core

Reuse core's `cleanName` to strip bidi controls, zero-width characters and
newlines, and to cap the displayed length. The model carries both the cleaned
display label and the exact on-disk name used for R1's lookup; the two are never
conflated. Capabilities are keyed by their exact on-disk name, so two names
differing only in case or Unicode normalisation stay two entries and neither
captures the other's link.

### R7 — a date in a folder name is a real date or it is not a date

**Implemented.** `isRealArchiveDate` in `openspec/repo.ts` rebuilds the three
numbers and compares, because the shape alone accepts `2026-13-45` and — worse —
`2026-02-30`, which `new Date` silently rolls forward to March 1, displaying a
date that is not the one on disk. It also refuses anything before 2000-01-01 or
more than a day in the future, so `9999-99-99` cannot pin its group to the top
of the one view whose job is to show what shipped most recently.

A folder whose date fails is **undated**: the whole folder name stays the id, so
nothing is lost, the change joins the "no date recorded" group, and a warning
names it. The view never formats a value it did not validate.

### R8 — a finish date for unarchived work has one documented source

See "What a finish date is" above: there is none, and the view says so. If one
is ever added it is SpecSquad's own `decisions.jsonl` timestamp — never mtime,
never repo text — and it passes R7's validation and future-date clamp.

### R9 — capability-keyed collections are `Map`, never object literals

Anything keyed by a capability name is a `Map`, or an object made with
`Object.create(null)` and read with `Object.hasOwn`. Capability names come from
the filesystem, so `__proto__` is reachable; a tier name, which is allow-listed
by the policy, is not. A capability called `__proto__` appears as an ordinary
capability and alters no prototype. This is the same bug class as the
`vocabulary('__proto__')` fix in `src/vocabulary.ts`.

### R10 — the read-only promise gets a mechanical guard

The specs parser opens files with `readFile` only and imports nothing from
`fs/safeWrite.ts`. Task 4.5's test asserts `openspec/` is byte-identical after a
parse and a render; `git diff --exit-code openspec/` belongs in CI, now that this
change doubles how much of `openspec/` the product reads.

## What this change does not do

No writes. No child processes. No new dependency. `openspec/` stays read-only,
and nothing is archived by SpecSquad — whether a change is archived stays the
folder's business and the user's decision.
