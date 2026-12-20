---
tags: [vscode, ux]
---
# A place for finished work, and for the specs it produced

## Why
Nothing in the product shows what has been completed. `Done` is the last column
in a horizontal scroll, `Archived` is hidden behind a toggle, and archived
changes are left out of the dashboard counts entirely. A repo that follows this
one's own advice — finished work recorded in git rather than re-told as archive
folders — has no completed work on the board at all.

That is the smaller half. The larger one is that `openspec/specs/`, where merged
requirements live, is not shown anywhere. The board answers "what is in flight?"
and never "what does this system do?". Requirements reach the UI only as a `+5`
chip on a card, and a change's own `specs/<capability>/spec.md` can be opened but
not read in place. SpecSquad routes work against specs it never displays.

## What changes
Finished work moves out of the board into a view of its own, grouped by when it
finished, with the counts it was left out of.

A capability view reads `openspec/specs/` and each change's deltas, and shows
requirements per capability: what is specified today, and what the open changes
would add, modify, remove or rename.

## What this does not do
No writes. Both views read what the parser already produces; `openspec/` stays
read-only, as it is everywhere else.

Nothing is archived by SpecSquad. Whether a change is archived is the folder's
business, and stays the user's to decide.
