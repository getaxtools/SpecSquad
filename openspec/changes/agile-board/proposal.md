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
The user picks the vocabulary — Azure DevOps, Jira, or OpenSpec's own — asked
once and kept as a setting. Whichever is chosen, OpenSpec's own word stays
beside it, so the words teach the format instead of hiding it. Capability is
shown as the area the work belongs to rather than as a level of the tree.

A story gets its own derived status, so finished work inside an unfinished epic
reads as Done rather than as struck-out rows under In progress.

Many changes become tabs, with a home tab showing the portfolio: every epic,
its progress, the capabilities it touches and what is next.

A story can be opened on its own, with its tasks laid out in columns — not
started, started, done — so one part of a long change can be worked on without
reading the rest.

## Why capability is not a story
A capability is an area of behaviour that outlives every change that touches it,
which is Azure DevOps's Area Path, not a story. It is also not where tasks live:
a change's deltas and its tasks are two parallel trees, and nesting tasks under
a capability would promise a drill-down that has nothing behind it.

## Why the focused board has three columns, not four
A task in OpenSpec is a checkbox: done or not. "Started" can be derived, because
a run record carries a task key, so a task dispatched but not yet ticked is a
real state. Review cannot: the review record carries a change id and no task
key, so a review column would move every task of a change at once and name a
state the data does not hold. Three honest columns beat four familiar ones.

## What this does not do
No change to `deriveStatus`, to the queue or to any status written anywhere. A
story's status is derived for display from the ticks it already has.

No new vocabulary beyond the three. A user who wants their own words is asking
for a different feature, and nobody has.

No writes to `openspec/`. The vocabulary lives in a setting.
