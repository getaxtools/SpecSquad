## 1. The vocabulary
- [x] 1.1 Add `specsquad.vocabulary`: `ado`, `jira` or `openspec`, defaulting
      to OpenSpec's own words
- [x] 1.2 Ask once, the first time the board is opened, and keep the answer in
      the setting rather than asking again
- [x] 1.3 Name every level from the chosen vocabulary, and keep OpenSpec's own
      word beside it
- [x] 1.4 Fall back to OpenSpec's words when the setting holds anything else
- [x] 1.5 Relabel without a reload when the setting changes
- [x] 1.6 Show a capability as the area a change belongs to, not as a level
      that tasks hang from
- [x] 1.7 Add a short legend, so the mapping is stated once rather than guessed

## 2. Story status
- [x] 2.1 Derive a status per section from its own ticks
- [x] 2.2 Show a finished section as Done with its count, not as struck rows
- [x] 2.3 Leave `deriveStatus`, the queue and every existing count untouched

## 3. Tabs and the home tab
- [x] 3.1 Give each change a tab
- [x] 3.2 Make the board the home view: every epic, its progress, its
      capabilities and the next task waiting, in the words chosen. A second
      view beside it would hold the same thing twice
- [x] 3.3 Keep a single-change repo from choosing between identical tabs
- [x] 3.4 Remember the open tab across a reload, without writing to `openspec/`

## 4. The focused story
- [x] 4.1 Open a story on its own, showing only its tasks
- [x] 4.2 Add the trail back to the change and to the whole plan
- [x] 4.3 Lay its tasks out in three columns: not started, started, done
- [x] 4.4 Read "started" from a run record, the only per-task sign work began
- [x] 4.5 Say what would fill an empty column, rather than leaving it blank
- [x] 4.6 Name the columns from the chosen vocabulary
- [x] 4.7 Remember the focused story across a reload, as the open tab is

## 5. Prove it
- [x] 5.1 Test that a fully-ticked section reads Done while its change is still
      in progress
- [x] 5.2 Test that story status changes nothing about change status or the queue
- [x] 5.3 Test the home tab against a repo with several changes, and with one
- [x] 5.4 Test that a change with no sections still renders
- [x] 5.5 Test each vocabulary names every level, and an unknown value falls
      back to OpenSpec's words
- [x] 5.6 Test that every task of a focused story lands in exactly one column
- [x] 5.7 Test that a dispatched, unticked task reads as started
- [x] 5.8 Test that the whole change renders when a focused story is gone from
      `tasks.md`, so a rename does not strand the view
