---
tags: [vscode, ux]
---
# Show the plan's own shape: sections, capabilities and what is stalled

## Why
The board flattens OpenSpec's four levels to two. A change is a card and a task
is a row; the two levels in between are parsed and then dropped.

`Task.section` is read by the parser, carried through `model.ts` into the
webview, and never rendered. So `chosen-plan-folder` shows as 21 undifferentiated
rows when the file itself is four named groups ("1. Decouple the session from the
workspace", "4. Prove it"). The capability a change touches is a `+5` chip with
no way to read the requirements behind it.

The same flattening is why "In progress" is hard to use. It is one bucket for
everything between the first tick and the last, so a change at 20/21 sits beside
one at 1/14 in folder order, and the column grows without bound.

## What changes
Three things, all in the extension; the data is already parsed.

Sections become collapsible groups inside a card, with their own counts.
Completed sections collapse by default, which is what makes a long change
readable without a scrollbar.

In progress sorts by completion, nearly-done first, and collapses past a
threshold behind "show N more".

A change whose `tasks.md` has not been touched for a while gets a **stalled**
badge, from `lstat` mtime — a property shown on the card, not a new status.

## What this does not do
No new status. Stalled work keeps `in_progress`, because its tasks are not
ticked: `done` means every task is done, and `buildQueue` reads `in_progress`
to decide what to offer next. A seventh status would have to be added to core,
the CLI, the MCP server and the queue, and would make the board disagree with
`tasks.md` — the file stays the truth.

No change to how status is derived.
