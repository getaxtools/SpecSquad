# Recording the listing demo GIF

The Marketplace listing leads with `packages/vscode/media/demo.gif`, and so does the
GitHub repo page. The image line stays commented out in both `packages/vscode/README.md`
and the root `README.md` until that file exists on `main`.

## Target

| | |
|---|---|
| File | `packages/vscode/media/demo.gif` |
| Length | 8–10 s, seamless loop |
| Capture | the whole primary screen, exported 1000 px wide |
| Frame rate | 12–15 fps |
| Size | under 2.5 MB (the listing serves it; larger visibly stalls) |

## Before recording

1. Press F5 ("Run SpecSquad extension (sample repo)"). This opens a **second
   VS Code window** on `packages/core/test/fixtures/basic`. Record that window,
   not the development one. The launch config points there already — there is
   nothing to open by hand.
2. Check the fixture has no `.specsquad/decisions.jsonl`. A saved tier override
   there shows as `pinned` in the first frame and spoils the reveal in shot 4.
   On a clean checkout the fixture holds only `openspec/`, so there is usually
   nothing to delete — this matters only when re-recording after shot 4.
3. Dismiss the blue "Using the default routing rules" banner: click **Create
   routing rules**, choose **Create**, then close the `routing.yaml` tab it
   opens. The banner says the rules are unconfigured, which is the wrong first
   frame for a listing that sells reviewable routing rules, and it costs a band
   of vertical space. This writes `.specsquad/routing.yaml` only; `pinned`
   depends on `decisions.jsonl`, so shot 4 still works.

   **Delete the fixture's `.specsquad/` once you have the GIF.** Several CLI
   tests assert that fixture has no policy file and fail while it exists:

   ```sh
   rm -rf packages/core/test/fixtures/basic/.specsquad
   ```

   It is gitignored, so it cannot be committed by accident, but it still breaks
   a local test run.
4. Theme: Dark Modern. Zoom in two steps (`Ctrl+=` twice) — at 1000 px the default
   13 px board text is unreadable.
5. Close the side bar (`Ctrl+B`) and panel (`Ctrl+J`). The board should own the frame.

## Recording it

`scripts/capture-demo.ps1` records the screen and encodes the GIF in one step.
It needs ffmpeg (`winget install Gyan.FFmpeg`, then a new terminal).

```powershell
# See your screens and which VS Code windows are open.
powershell -ExecutionPolicy Bypass -File scripts/capture-demo.ps1 -ShowRegion

# Record 10 s after a 5 s countdown, straight to packages/vscode/media/demo.gif.
powershell -ExecutionPolicy Bypass -File scripts/capture-demo.ps1 -Seconds 10 -Delay 5
```

By default it captures the whole primary screen and scales to 1000 px, so
maximize the Extension Development Host window and let the board fill it. It
refuses to overwrite an existing `demo.gif` unless you pass `-Force`, and it
reports the finished size against the 2.5 MB budget.

Useful switches when the first take is too big or too fast: `-Fps 12`,
`-OutWidth 900`, `-Seconds 8`. A 10 s full-screen take at the defaults measured
0.5 MB, so there is room to spare.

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
