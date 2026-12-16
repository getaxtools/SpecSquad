## ADDED Requirements
### Requirement: SpecSquad plans its own work
The repo SHALL keep its remaining work as OpenSpec changes.

#### Scenario: the CLI is run on this repo
- WHEN `specsquad list` runs at the repo root
- THEN it reports this repo's own changes and their tasks
