---
name: release-vscode
description: Release the SpecSquad VS Code extension - the version bump, CHANGELOG, checks, tag and the Marketplace gates, and the traps that have actually cost time here (a release tag cannot be moved, CI must be green before tagging, a pushed tag starts a real publish, the F5 host loads the installed copy when its version matches). Use when asked to release, publish, cut a version, bump the version, tag a release or build a .vsix of packages/vscode, and when a publish or release CI run fails.
---

# Releasing specsquad-vscode

Publishing is automated. A tag `vscode-v<version>` starts `.github/workflows/publish.yml`; nothing else publishes, and no manual `vsce publish` is ever run from a machine.

**Do not push a tag until CI is green on the exact commit you intend to tag.** Everything below follows from that.

## Rules that are not negotiable

1. **A release tag is immutable.** The `Release tags` ruleset covers `refs/tags/vscode-v*` with `deletion`, `non_fast_forward`, `creation`, `update` and **zero bypass actors**. Nobody can move or delete one, the owner included. A tag on a bad commit is spent: bump the version and tag again. Never try to force-push, delete or recreate one, and never suggest weakening the ruleset.
2. **The tag must equal the manifest version.** `publish.yml` fails if `vscode-v$version` does not match `packages/vscode/package.json`. Bump first, tag second.
3. **Publishing needs the owner.** Pushes authenticate as `getaxtools`; a `skbss` credential is pull-only and 403s. The final job waits at the `marketplace` environment's required reviewer, so a pushed tag never publishes unattended.
4. **Only the owner decides to publish.** Build a local `.vsix` freely; pushing a tag is a release and needs the owner's explicit go-ahead.

## The order

1. `git log --oneline vscode-v<last>..main` - what is in the release.
2. `git diff --name-only vscode-v<last>..main -- packages/vscode/src packages/vscode/webview packages/vscode/media packages/vscode/package.json packages/vscode/README.md` - **what actually ships**. Empty means no user-visible change; say so rather than inventing a CHANGELOG entry.
3. Pick the version with the owner. Bump: `npm version <v> --workspace specsquad-vscode --no-git-tag-version` (changes `packages/vscode/package.json` and `package-lock.json` only; the CHANGELOG is the next step and goes in the same commit).
4. CHANGELOG entry at the top of `packages/vscode/CHANGELOG.md`, in the existing voice: what a user notices, no commit SHAs, no internals. If nothing user-visible shipped, say that plainly.
5. `npm run build && npm run typecheck && npm test` - all three, all green.
6. `npm run package -w specsquad-vscode`, then confirm the built `.vsix` really contains the change (`unzip -p packages/vscode/specsquad.vsix extension/dist/extension.js | grep ...`) and that `extension/package.json` has the new version.
7. Run `release-auditor` unless the owner waives it. `CLAUDE.md` requires it before any `.vsix` or publish; publish only on READY TO PUBLISH. If waived, record that it was the owner's call.
8. Commit: `release(vscode): <version>, <what changed>`. Subject under 100 characters, never a Claude co-author or "Generated with" line.
9. **Push the branch and wait for CI to pass on that commit.** Only then tag and push the tag.
10. `git tag -a vscode-v<version> -m "SpecSquad for OpenSpec <version>"`, then `git push origin vscode-v<version>`.

## What has actually gone wrong here

**Tagging a red commit (0.2.0).** The tag was cut and pushed while `main` was failing, so `publish.yml` stopped at `npm test` and nothing published. The tag could not be moved, so 0.2.0 was abandoned and re-released as 0.2.1. **Check CI before tagging; that one habit prevents the whole class.**

**Two CI failures that were not what they looked like:**

- *20 Windows failures, 923 tests green locally.* `os.tmpdir()` returns an 8.3 short name on a GitHub runner (`C:\Users\RUNNER~1\...`), and `fs/promises.realpath` expands it while `fs.realpathSync` and `path.resolve` do not. The **tests** were wrong, not the product. A local green run proves nothing about CI when the machine's user name is under 9 characters. Reproduce with `TMP`/`TEMP` pointed at a short path before changing anything.
- *One Ubuntu failure, Windows green.* Deleting a watched folder gives Linux a `rename` whose filename is `''` (`pathRelative(root, root)`), while Windows repeats the folder's extended-length path forever. Platform behaviour, not a regression.

The lesson both times: **find out why CI disagrees with the machine before editing product code.** Read the failing assertion, reproduce the platform's condition, and decide whether the test or the code is wrong. A test asserting one exact wording of a racing message is a flaky test, not a bug.

**Do not do these when a release CI run fails:** move or delete the tag; re-run until it passes; weaken an assertion so it stops failing; change product code to satisfy a test you have not understood. Fix the real cause, push it, let CI go green, then release under a new version.

## F5 and the installed copy

The Extension Development Host loads the **installed** extension when it has the same id and version as the dev copy, so a change appears to do nothing. Symptom: the dev host runs (the fixture repo's data is shown) but the new behaviour is missing.

```
code --uninstall-extension getaxtools.specsquad-vscode   # then F5
code --install-extension packages/vscode/specsquad.vsix --force   # to restore
```

Confirm which build is loaded by grepping both bundles for a string only the new one has.

## Checks worth keeping

- The `.vsix` ships 17 files and no `node_modules`, sources, maps or tests; `vsce ls` without `--no-dependencies` is misleading - inspect the real archive.
- Nothing in `openspec/` changes during a release.
- Encoding on every file touched: no BOM, no CRLF, no mojibake. Never rewrite a source file with PowerShell `Set-Content`; it has corrupted `extension.ts` here before.
