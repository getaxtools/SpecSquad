## 1. Sections
- [ ] 1.1 Group a card's tasks by `Task.section`, keeping file order
- [ ] 1.2 Give each group its own done count and a collapse control
- [ ] 1.3 Collapse a fully-done section by default; leave a partly-done one open
- [ ] 1.4 Handle a `tasks.md` with no headings, without rendering an empty group

## 2. In progress
- [ ] 2.1 Sort In progress by completion, nearest to done first
- [ ] 2.2 Collapse past a threshold behind one "show N more" control
- [ ] 2.3 Keep the sort stable when two changes are equally far along

## 3. Stalled
- [ ] 3.1 Read `tasks.md` mtime in core, beside the existing `lstat`
- [ ] 3.2 Show a stalled badge with the idle time, status unchanged
- [ ] 3.3 Make the threshold a policy value rather than a constant

## 4. Prove it
- [ ] 4.1 Test that sections render in file order with the right counts
- [ ] 4.2 Test that a change with no headings is unchanged from today
- [ ] 4.3 Test that a stalled change keeps `in_progress` and stays in the queue
- [ ] 4.4 Test that the staleness check writes nothing and spawns nothing
