import { afterEach, describe, expect, it, vi } from 'vitest';
import { WATCH_DIRS } from '@specsquad/core';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { promises as fsp, watch as fsWatch } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
type Flush = { paths: string[]; full: boolean };
import { startWatch } from '../src/watch.js';
import { mkdtempReal } from '@test/tmp';

/**
 * QA additions for the "watched folder deleted" handling in src/watch.ts.
 *
 * What the real platforms do, as measured while writing these:
 *  - Node's JS recursive watcher (what `fs.watch(dir, {recursive:true})` is on
 *    Linux, Node 20-24) reports deletion of the ROOT as `rename` with filename
 *    `''` (path.relative(root, root)), never `null`, then goes silent. It emits
 *    neither `error` nor `close`. See the "real Node watcher" test below.
 *  - CI run 50501213516 (ubuntu, Node 22.24.0) failed that test with
 *    "expected +0 to be 1" after 577 ms: the process EXITED 0 (event loop
 *    drained once the watchers were gone); it did not hang.
 */

type Driveable = {
  emit: (event: string, filename: string | null | undefined) => void;
  fire: (event: 'error' | 'close', arg?: unknown) => void;
  closeCalls: number;
};

/**
 * Like fs.watch as startWatch uses it: (path, options, listener) => watcher,
 * `on()` returns the watcher, and `close()` is idempotent and emits `close`
 * (Node does, synchronously for the JS recursive watcher, on nextTick for the
 * native one). Unlike a real watcher it never delivers events by itself.
 */
function faithfulWatchFn(): { watchFn: typeof fsWatch; made: Driveable[]; args: unknown[][] } {
  const made: Driveable[] = [];
  const args: unknown[][] = [];
  const watchFn = ((p: unknown, o: unknown, cb: (e: string, f: string | null | undefined) => void) => {
    args.push([p, o]);
    const listeners: Record<string, ((arg?: unknown) => void)[]> = {};
    let closed = false;
    const w = {
      close: () => {
        d.closeCalls++;
        if (closed) return;
        closed = true;
        for (const fn of listeners['close'] ?? []) fn();
      },
      on: (event: string, fn: (arg?: unknown) => void) => {
        (listeners[event] ??= []).push(fn);
        return w;
      },
    };
    const d: Driveable = {
      emit: (event, filename) => {
        if (!closed) cb(event, filename);
      },
      fire: (event, arg) => {
        for (const fn of listeners[event] ?? []) fn(arg);
      },
      closeCalls: 0,
    };
    made.push(d);
    return w;
  }) as unknown as typeof fsWatch;
  return { watchFn, made, args };
}

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));
const DIST_WATCH = fileURLToPath(new URL('../dist/watch.js', import.meta.url));

const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

/** A repo copy with both watched folders present. */
async function tmpRepo(): Promise<string> {
  const d = await mkdtempReal('specsquad-watchqa-');
  dirs.push(d);
  await cp(FIXTURE, d, { recursive: true });
  await mkdir(path.join(d, '.specsquad'), { recursive: true });
  // Merged specs are watched too, so the fixture needs the folder for a watcher
  // to exist for it. An absent folder is simply not watched.
  await mkdir(path.join(d, 'openspec', 'specs'), { recursive: true });
  return d;
}

/**
 * The watcher for one watched folder, found by the path it was created with
 * rather than by position: WATCH_DIRS grows, and a test that counts positions
 * breaks when it does.
 */
function watcherFor<T>(made: T[], args: unknown[][], root: string, dir: string): T {
  const want = path.join(root, ...dir.split('/'));
  const i = args.findIndex((a) => a[0] === want);
  expect(i, `no watcher was created for ${dir}`).toBeGreaterThanOrEqual(0);
  return made[i]!;
}

const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

describe('startWatch: watched folder deleted (QA)', () => {
  it('passes {recursive:true} and the absolute folder path to the watch function', async () => {
    const dir = await tmpRepo();
    const { watchFn, args } = faithfulWatchFn();
    const h = await startWatch({ root: dir, onFlush: async () => {}, onGone: () => {}, watchFn });
    expect(args.map((a) => a[0])).toEqual(WATCH_DIRS.map((w) => path.join(dir, ...w.split('/'))));
    for (const a of args) expect(a[1]).toEqual({ recursive: true });
    h.close();
  });

  // The value Node's JS recursive watcher really uses on Linux.
  it("gives up when the root's own deletion arrives with an EMPTY STRING filename", async () => {
    const dir = await tmpRepo();
    const { watchFn, made } = faithfulWatchFn();
    const gone: string[] = [];
    const h = await startWatch({ root: dir, onFlush: async () => {}, onGone: (r) => gone.push(r), watchFn });
    await rm(path.join(dir, 'openspec', 'changes'), { recursive: true, force: true });
    made[0]!.emit('rename', '');
    await vi.waitFor(() => expect(gone).toHaveLength(1));
    expect(gone[0]).toBe('openspec/changes no longer exists; stopping');
    h.close();
  });

  it('gives up when the filename is undefined', async () => {
    const dir = await tmpRepo();
    const { watchFn, made } = faithfulWatchFn();
    const gone: string[] = [];
    const h = await startWatch({ root: dir, onFlush: async () => {}, onGone: (r) => gone.push(r), watchFn });
    await rm(path.join(dir, 'openspec', 'changes'), { recursive: true, force: true });
    made[0]!.emit('rename', undefined);
    await vi.waitFor(() => expect(gone).toHaveLength(1));
    h.close();
  });

  it('gives up when the folder was replaced by a file', async () => {
    const dir = await tmpRepo();
    const { watchFn, made, args } = faithfulWatchFn();
    const gone: string[] = [];
    const h = await startWatch({ root: dir, onFlush: async () => {}, onGone: (r) => gone.push(r), watchFn });
    await rm(path.join(dir, '.specsquad'), { recursive: true, force: true });
    await writeFile(path.join(dir, '.specsquad'), 'not a folder');
    watcherFor(made, args, dir, '.specsquad').emit('rename', '');
    await vi.waitFor(() => expect(gone).toHaveLength(1));
    expect(gone[0]).toBe('.specsquad no longer exists; stopping');
    h.close();
  });

  it('gives up, naming the folder, when .specsquad (the second watched folder) is deleted', async () => {
    const dir = await tmpRepo();
    const { watchFn, made, args } = faithfulWatchFn();
    const gone: string[] = [];
    const h = await startWatch({ root: dir, onFlush: async () => {}, onGone: (r) => gone.push(r), watchFn });
    await rm(path.join(dir, '.specsquad'), { recursive: true, force: true });
    watcherFor(made, args, dir, '.specsquad').emit('rename', '');
    await vi.waitFor(() => expect(gone).toHaveLength(1));
    expect(gone[0]).toBe('.specsquad no longer exists; stopping');
    // giving up closes EVERY watcher, including those for folders that are fine
    expect(made[0]!.closeCalls).toBeGreaterThan(0);
    expect(made[1]!.closeCalls).toBeGreaterThan(0);
    h.close();
  });

  it('reports once, and closes both watchers, when both folders go at once', async () => {
    const dir = await tmpRepo();
    const { watchFn, made } = faithfulWatchFn();
    const gone: string[] = [];
    const h = await startWatch({ root: dir, onFlush: async () => {}, onGone: (r) => gone.push(r), watchFn });
    await rm(path.join(dir, 'openspec', 'changes'), { recursive: true, force: true });
    await rm(path.join(dir, '.specsquad'), { recursive: true, force: true });
    made[0]!.emit('rename', '');
    made[1]!.emit('rename', '');
    made[0]!.fire('close');
    made[1]!.fire('close');
    await vi.waitFor(() => expect(gone).toHaveLength(1));
    await settle();
    expect(gone).toHaveLength(1);
    expect(made[0]!.closeCalls).toBeGreaterThan(0);
    expect(made[1]!.closeCalls).toBeGreaterThan(0);
    h.close();
  });

  it('ignores nameless events and closes that arrive after it already gave up', async () => {
    const dir = await tmpRepo();
    const { watchFn, made } = faithfulWatchFn();
    const gone: string[] = [];
    const flushes: Flush[] = [];
    const h = await startWatch({
      root: dir,
      onFlush: async (f) => void flushes.push(f),
      onGone: (r) => gone.push(r),
      watchFn,
    });
    await rm(path.join(dir, 'openspec', 'changes'), { recursive: true, force: true });
    made[0]!.emit('rename', '');
    await vi.waitFor(() => expect(gone).toHaveLength(1));
    const stat = vi.spyOn(fsp, 'stat');
    made[0]!.emit('rename', '');
    made[0]!.emit('rename', null);
    made[1]!.emit('rename', '');
    made[0]!.fire('close');
    made[1]!.fire('close');
    await settle(400);
    expect(gone).toHaveLength(1);
    expect(flushes).toEqual([]);
    expect(stat).not.toHaveBeenCalled();
    h.close();
  });

  // The ownership guard in the `close` listener. Without it, closing after the
  // tree is already gone would report the tree as vanished a second time.
  it('does not report the tree as gone when WE close the watch after it was deleted', async () => {
    const dir = await tmpRepo();
    const { watchFn } = faithfulWatchFn();
    const gone: string[] = [];
    const h = await startWatch({ root: dir, onFlush: async () => {}, onGone: (r) => gone.push(r), watchFn });
    await rm(path.join(dir, 'openspec', 'changes'), { recursive: true, force: true });
    h.close(); // the fake emits 'close' from close(), as Node does
    await settle(300);
    expect(gone).toEqual([]);
  });

  it('keeps ordinary named events working: they batch and never trigger a give-up', async () => {
    const dir = await tmpRepo();
    const { watchFn, made } = faithfulWatchFn();
    const gone: string[] = [];
    const flushes: Flush[] = [];
    const h = await startWatch({
      root: dir,
      onFlush: async (f) => void flushes.push(f),
      onGone: (r) => gone.push(r),
      watchFn,
    });
    made[0]!.emit('change', 'add-auth/tasks.md');
    await vi.waitFor(() => expect(flushes).toHaveLength(1));
    expect(flushes[0]).toEqual({ paths: ['openspec/changes/add-auth/tasks.md'], full: false });
    expect(gone).toEqual([]);
    h.close();
  });

  // The `checking` guard drops a nameless event while a stat is in flight. If
  // that stat was issued BEFORE the folder was deleted and completes with
  // "still a folder", the deletion event that arrived meanwhile is lost, and
  // on Linux no further event ever comes (the process then exits 0 silently).
  it('does not lose a deletion event that arrives while an earlier check is still in flight', async () => {
    const dir = await tmpRepo();
    const { watchFn, made } = faithfulWatchFn();
    const gone: string[] = [];
    const h = await startWatch({ root: dir, onFlush: async () => {}, onGone: (r) => gone.push(r), watchFn });

    const real = fsp.stat.bind(fsp);
    let release: () => void = () => {};
    let calls = 0;
    vi.spyOn(fsp, 'stat').mockImplementation(((p: never, o?: never) => {
      calls++;
      if (calls > 1) return real(p, o);
      const early = real(p, o); // sees the folder as it is NOW (still there)
      return new Promise((resolve) => {
        release = () => void early.then(resolve);
      });
    }) as never);

    made[0]!.emit('rename', ''); // check #1 starts; its stat answers "still a folder"
    await rm(path.join(dir, 'openspec', 'changes'), { recursive: true, force: true });
    made[0]!.emit('rename', ''); // the real deletion event, while check #1 is in flight
    release();
    await vi.waitFor(() => expect(gone).toHaveLength(1), { timeout: 2000 });
    h.close();
  });
});

describe("startWatch against Node's real JS recursive watcher (QA)", () => {
  // `fs.watch(dir, {recursive:true})` on Linux IS this class. Driving it
  // directly reproduces the ubuntu behaviour on any OS, without a Linux box.
  // It needs `--expose-internals`; if a future Node moves it, the test skips.
  it.each(['openspec/changes', '.specsquad'])('gives up when %s is deleted', async (victim) => {
    const dir = await tmpRepo();
    await writeFile(path.join(dir, '.specsquad', 'x.json'), '{}');
    const script = `
      let m;
      try { m = require('internal/fs/recursive_watch'); } catch { console.log('UNAVAILABLE'); process.exit(77); }
      const { FSWatcher, kFSWatchStart } = m;
      if (typeof FSWatcher !== 'function' || typeof kFSWatchStart !== 'symbol') { console.log('UNAVAILABLE'); process.exit(77); }
      const fs = require('fs'), path = require('path');
      const [, distUrl, root, victim] = process.argv;
      const watchFn = (p, o, cb) => { const w = new FSWatcher({ recursive: true, persistent: true }); w.on('change', cb); w[kFSWatchStart](p); return w; };
      import(distUrl).then(async (mod) => {
        const kill = setTimeout(() => { console.log('HUNG'); process.exit(3); }, 6000);
        await mod.startWatch({ root, watchFn, onFlush: async () => {}, onGone: (r) => { console.log('GONE ' + r); clearTimeout(kill); process.exit(0); } });
        setTimeout(() => fs.rmSync(path.join(root, ...victim.split('/')), { recursive: true, force: true }), 200);
      });
    `;
    const r = spawnSync(
      process.execPath,
      ['--expose-internals', '-e', script, pathToFileURL(DIST_WATCH).href, dir, victim],
      { encoding: 'utf8', timeout: 15000 },
    );
    if (r.status === 77) return; // internal module not reachable on this Node
    expect(r.stdout).toContain(`GONE ${victim} no longer exists; stopping`);
    expect(r.status).toBe(0);
  }, 20000);
});
