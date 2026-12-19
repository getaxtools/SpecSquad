import { promises as fs, watch as fsWatch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { Batcher, StormDetector, WATCH_DIRS, isRootSignal, toRepoPath, type Flush } from '@specsquad/core';

/**
 * Host glue for `specsquad watch`: creates Node watchers and feeds core's
 * `Batcher`. The batching policy, the path checks and the storm threshold live
 * in core (`watchBatch.ts`), shared with the VS Code extension.
 *
 * Node's recursive `fs.watch` is used rather than a watcher dependency: the CLI
 * depends only on @specsquad/core, and Node 20+ watches recursively on Windows,
 * macOS and Linux.
 */

export type WatchHandle = { close: () => void };

export interface WatchOptions {
  root: string;
  /** Called with each batch of repo-relative paths, or a full-reload request. */
  onFlush: (f: Flush) => Promise<void>;
  /** Called once when the watched tree goes away or events storm. */
  onGone: (reason: string) => void;
  /** Injectable for tests. */
  watchFn?: typeof fsWatch;
}

/**
 * Watch the repo's OpenSpec and SpecSquad folders.
 *
 * One watcher per folder, created once and never from inside a handler, all
 * closed by `close()`. A missing `.specsquad` is not an error (it appears on
 * `init`); a missing `openspec/changes` is, and the caller reports it.
 */
export async function startWatch(opts: WatchOptions): Promise<WatchHandle> {
  const watchFn = opts.watchFn ?? fsWatch;
  const batcher = new Batcher(opts.onFlush);
  const storm = new StormDetector();
  const watchers: FSWatcher[] = [];
  let gone = false;

  const close = (): void => {
    batcher.stop();
    for (const w of watchers.splice(0)) {
      try {
        w.close();
      } catch {
        // already closed
      }
    }
  };

  const giveUp = (reason: string): void => {
    if (gone) return;
    gone = true;
    close();
    opts.onGone(reason);
  };

  for (const dir of WATCH_DIRS) {
    const abs = path.join(opts.root, ...dir.split('/'));
    /**
     * Is the watched folder still a folder? Give up if not, else reload it all.
     *
     * One check at a time: a tree churning below the storm threshold would
     * otherwise queue a stat, and a full reload, per event.
     */
    let checking: Promise<void> | undefined;
    const confirmStillThere = (): Promise<void> =>
      (checking ??= fs
        .stat(abs)
        .then(
          (st) => {
            if (!st.isDirectory()) giveUp(`${dir} no longer exists; stopping`);
            else batcher.addFull();
          },
          () => giveUp(`${dir} no longer exists; stopping`),
        )
        .finally(() => {
          checking = undefined;
        }));
    const exists = await fs.stat(abs).then((s) => s.isDirectory(), () => false);
    if (!exists) continue;
    const w = watchFn(abs, { recursive: true }, (_event, filename) => {
      if (gone) return;
      if (storm.hit()) {
        giveUp(`${dir} is producing events faster than it can be read; stopping`);
        return;
      }
      // A nameless event has to be checked, not ignored. Measured on Windows
      // (Node 24), deleting the watched folder repeats its own
      // extended-length path forever, which `isRootSignal` catches. Linux
      // gives no such storm: the ubuntu CI job hung here until this branch
      // existed, because a nameless `rename` fell through to `toRepoPath`,
      // came back undefined and was dropped.
      if (filename === null || filename === undefined || filename === '') {
        void confirmStillThere();
        return;
      }
      if (isRootSignal(dir, filename)) {
        // The watched folder itself was touched: check whether it is still there.
        void confirmStillThere();
        return;
      }
      const rel = toRepoPath(dir, filename);
      if (rel) batcher.add(rel);
    });
    w.on('error', (e: Error) => giveUp(`${dir} can no longer be watched: ${e.message}`));
    // Belt and braces for a platform that drops the watch without a usable
    // event: measured on Windows, deletion emits neither `close` nor `error`,
    // so this never fires there. `close()` above empties `watchers` first, so
    // a close we asked for cannot be mistaken for the tree disappearing, and
    // `gone` makes a double-fire with the branch above harmless.
    w.on('close', () => {
      if (watchers.includes(w)) void confirmStillThere();
    });
    watchers.push(w);
  }

  return { close };
}
