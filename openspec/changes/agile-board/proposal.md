---
tags: [vscode, ux]
---
# A drillable board in vocabulary people already know

## Why
Two problems, one cause.

OpenSpec's words are its own. Someone arriving from Azure DevOps or Jira meets
"change", "capability", "delta" and "section" and has to learn four terms before
reading a board. They already know this shape: an epic holding stories holding
tasks.

And the board states the shape badly. A change is `in_progress` from the first
tick to the last, so a section whose tasks are all done is drawn as struck-out
rows inside a column labelled In progress. The board says "in progress" about
work that is finished, because OpenSpec has no status below the change and the
board never derived one.

## What changes
Each level gains the familiar name beside its own: Epic (change), Story
(section), Task (task), with capability shown as the area it belongs to rather
than as a level of the tree. The OpenSpec term stays visible, so the board and
the files still describe the same thing.

A story gets its own derived status, so finished work inside an unfinished epic
reads as Done rather than as struck-out rows under In progress.

Many changes become tabs, with a home tab showing the portfolio: every epic,
its progress, the capabilities it touches and what is next.

## Why capability is not a story
A capability is an area of behaviour that outlives every change that touches it,
which is Azure DevOps's Area Path, not a story. It is also not where tasks live:
a change's deltas and its tasks are two parallel trees, and nesting tasks under
a capability would promise a drill-down that has nothing behind it.

## What this does not do
No change to `deriveStatus`, to the queue or to any status written anywhere. A
story's status is derived for display from the ticks it already has.

No writes to `openspec/`.
