---
tags: [docs, planning]
---
# Plan SpecSquad's own work as OpenSpec changes

## Why
Phase 0 asked for this from day one and it never happened: the repo had no
`openspec/`, so SpecSquad had never been pointed at itself. That left out the
cheapest test there is — the tool reading a real repo that is not a fixture,
with real churn, instead of a hand-built tree under `test/fixtures`.

## What changes
`openspec/` holds SpecSquad's own planning, and `core/test/dogfood.test.ts`
parses it on every test run, so a parser that works on fixtures but not on a
maintained repo fails the build.

Kept deliberately thin. Finished work is not re-told here as archive folders:
git history already records it. Changes blocked on the owner (Open VSX needs a
claimed namespace, and a PAT for an extension's first version) are tracked in
the development plan, not here.

Fixture repos stay as they are: every delta kind, malformed `tasks.md` and CRLF
are already covered by unit fixtures in `core/test/edge.test.ts`, so whole-repo
fixtures would add maintenance without adding coverage.
