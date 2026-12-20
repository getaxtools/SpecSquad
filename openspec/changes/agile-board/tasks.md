## 1. The vocabulary
- [ ] 1.1 Label a change Epic, a section Story and a task Task, each with its
      OpenSpec term beside it
- [ ] 1.2 Show a capability as the area a change belongs to, not as a level
      that tasks hang from
- [ ] 1.3 Add a short legend, so the mapping is stated once rather than guessed

## 2. Story status
- [ ] 2.1 Derive a status per section from its own ticks
- [ ] 2.2 Show a finished section as Done with its count, not as struck rows
- [ ] 2.3 Leave `deriveStatus`, the queue and every existing count untouched

## 3. Tabs and the home tab
- [ ] 3.1 Give each change a tab
- [ ] 3.2 Build the home tab: every epic, its progress, its capabilities and
      the next task waiting
- [ ] 3.3 Keep a single-change repo from choosing between identical tabs
- [ ] 3.4 Remember the open tab across a reload, without writing to `openspec/`

## 4. Prove it
- [ ] 4.1 Test that a fully-ticked section reads Done while its change is still
      in progress
- [ ] 4.2 Test that story status changes nothing about change status or the queue
- [ ] 4.3 Test the home tab against a repo with several changes, and with one
- [ ] 4.4 Test that a change with no sections still renders
