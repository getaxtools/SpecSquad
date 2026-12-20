## 1. Finished view
- [x] 1.1 Add a view listing done and archived changes, newest first
- [x] 1.2 Group by when the work finished, falling back to change id when a
      change carries no date
- [x] 1.3 Include changes that are done but never archived, for a repo that
      records finished work in git rather than archive folders
- [x] 1.4 Take Done and Archived off the board once the view holds them

## 2. Counts
- [x] 2.1 Count archived changes in the dashboard totals
- [x] 2.2 Keep "in progress" and "in review" meaning what they mean today

## 3. Capabilities
- [x] 3.1 Parse `openspec/specs/**` into capabilities and requirements
- [x] 3.2 Show each capability's requirements, openable at the source line
- [x] 3.3 Show the deltas open changes propose per capability, naming the change
- [x] 3.4 Say so plainly when a repo has no merged specs yet

## 4. Prove it
- [x] 4.1 Test the finished view on a repo with archive folders
- [x] 4.2 Test it on a repo with none, like this one
- [x] 4.3 Test that archived changes reach the totals
- [x] 4.4 Test the capability view against a repo whose specs are all in open
      changes, and one with merged specs
- [x] 4.5 Test that neither view writes to `openspec/`
- [x] 4.6 Test that an unreal or far-future archive date is treated as undated,
      keeps the whole folder name as its id, and warns (R7)

## 5. Rules for the capability view

From the design-stage threat model; see `design.md` R1-R10. Section 3 is not
written yet, so these are its tests, not this view's.

- [x] 5.1 Refuse an open request for a capability the current model does not
      list, and resolve a listed one from the model rather than the message (R1)
- [x] 5.2 Skip a capability directory whose name is not one path segment: `..`,
      `a/b`, a drive letter, a NUL, a Windows device name (R2)
- [x] 5.3 Do not follow a symlinked capability directory or `spec.md`, and warn;
      skip the test where the platform refuses to make the link (R3)
- [x] 5.4 Cap capabilities, depth and requirements per capability, truncating
      with a warning that names the count rather than throwing (R4)
- [x] 5.5 Cap the requirements sent to the webview and flag the truncation (R4)
- [x] 5.6 Parse a 2 MB single-line `spec.md` in well under a second (R5)
- [x] 5.7 Clean a capability name for display, keep the on-disk name for the
      lookup, and refuse an open request that names the cleaned label (R6)
- [x] 5.8 Keep two capabilities whose names differ only in case or Unicode
      normalisation as two entries, each linking to its own path (R6)
- [x] 5.9 A capability named `__proto__`, `constructor` or `prototype` appears
      as an ordinary capability and pollutes no prototype (R9)
- [x] 5.10 Reading the specs tree leaves `openspec/` byte-identical, and CI runs
      `git diff --exit-code openspec/` after the tests (R10)
