## 1. Finished view
- [ ] 1.1 Add a view listing done and archived changes, newest first
- [ ] 1.2 Group by when the work finished, falling back to change id when a
      change carries no date
- [ ] 1.3 Include changes that are done but never archived, for a repo that
      records finished work in git rather than archive folders
- [ ] 1.4 Take Done and Archived off the board once the view holds them

## 2. Counts
- [ ] 2.1 Count archived changes in the dashboard totals
- [ ] 2.2 Keep "in progress" and "in review" meaning what they mean today

## 3. Capabilities
- [ ] 3.1 Parse `openspec/specs/**` into capabilities and requirements
- [ ] 3.2 Show each capability's requirements, openable at the source line
- [ ] 3.3 Show the deltas open changes propose per capability, naming the change
- [ ] 3.4 Say so plainly when a repo has no merged specs yet

## 4. Prove it
- [ ] 4.1 Test the finished view on a repo with archive folders
- [ ] 4.2 Test it on a repo with none, like this one
- [ ] 4.3 Test that archived changes reach the totals
- [ ] 4.4 Test the capability view against a repo whose specs are all in open
      changes, and one with merged specs
- [ ] 4.5 Test that neither view writes to `openspec/`
