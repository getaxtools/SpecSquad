# Recording the listing demo GIF

The Marketplace listing leads with `packages/vscode/media/demo.gif`, and so does the
GitHub repo page. The image line stays commented out in both `packages/vscode/README.md`
and the root `README.md` until that file exists on `main`.

## Target

| | |
|---|---|
| File | `packages/vscode/media/demo.gif` |
| Length | 8–10 s, seamless loop |
| Capture | 1280×800, exported 1000 px wide |
| Frame rate | 12–15 fps |
| Size | under 2.5 MB (the listing serves it; larger visibly stalls) |

## Before recording

1. Open `packages/core/test/fixtures/basic` — the F5 launch config
   ("Run SpecSquad extension (sample repo)") already points there.
2. Delete that fixture's `.specsquad/` directory, or a leftover override shows as
   `pinned` in the first frame and spoils the reveal in shot 4.
3. Theme: Dark Modern. Zoom in two steps (`Ctrl+=` twice) — at 1000 px the default
   13 px board text is unreadable.
4. Close the side bar (`Ctrl+B`) and panel (`Ctrl+J`). The board should own the frame.

## Shots

1. **Board at rest, 2.5 s.** Stats tiles, the Next up panel (`add-auth#1.2`, heavy,
   opus · effort high) with its "Why this tier" rows, and changes in status columns.
   This is the frame people screenshot, so hold it still.
2. **Expand `add-auth`, 1.5 s.** Per-task tiers appear, including `1.3 critical`.
   Keep task 2.1 out of frame: it is a docs task that routes `heavy` because a path
   rule matches the change's design doc, which reads wrong on camera.
3. **Click the `critical` tier chip, 1.5 s.** The board narrows to one task; other
   columns read "No matches". Click again to clear.
4. **Override `1.3` to `heavy`, 1.5 s.** The tier pill changes and a `pinned` badge
   appears — the policy proposed, you decided.
5. **Reset and collapse.** The last frame must match the first or the loop jumps.

## Leave out

The command palette (dead air), **Set Up Agents** (its unsaved editors look like the
extension is writing to your repo), **Usage and Cost** (empty without transcripts),
and any real repo — the fixture leaks nothing.

## Publishing it

Commit the GIF and push it to `main` **before** publishing the version that shows it.
`raw.githubusercontent.com` 404s until the blob exists on that branch, and the
Marketplace caches listing images aggressively.

`scripts/release-demo.sh` does the rest. From the repo root, once the GIF is in
`packages/vscode/media/`:

```sh
bash scripts/release-demo.sh 0.1.3
```

It checks the GIF is a real GIF and not oversized, that the tree is clean and `main`
is in sync, and that the tag is free; then it uncomments the hero image in both
READMEs, bumps the version, writes the changelog, rebuilds, runs the tests, and
verifies the built `.vsix` actually contains `demo.gif` with the image live. It commits and tags
locally and pushes nothing — it prints the two push commands and an undo line.

Pushing the tag starts `.github/workflows/publish.yml`, which waits for approval on
the `marketplace` environment before publishing.

Keep the URL absolute: `vsce` rewrites relative image paths against the repository
**root** and ignores `repository.directory`, so `media/demo.gif` would 404.
