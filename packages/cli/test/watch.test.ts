import { afterEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { watch as fsWatch } from 'node:fs';
import { startWatch } from '../src/watch.js';

type FakeWatcher = { close: () => void; on: () => void };

/** A stand-in for fs.watch that records the watchers it was asked to make. */
function fakeWatchFn(made: FakeWatcher[] = []): { watchFn: typeof fsWatch; made: FakeWatcher[] } {
  const watchFn = ((_p: unknown, _o: unknown, _cb: unknown) => {
    const w: FakeWatcher = { close: () => {}, on: () => {} };
    made.push(w);
    return w;
  }) as unknown as typeof fsWatch;
  return { watchFn, made };
}

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));

const dirs: string[] = [];
const kids: ReturnType<typeof spawn>[] = [];
afterEach(async () => {
  for (const c of kids.splice(0)) if (c.exitCode === null) c.kill('SIGKILL');
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function tmpCopy(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), 'specsquad-watch-'));
  dirs.push(d);
  await cp(FIXTURE, d, { recursive: true });
  return d;
}

/** Run `watch`, collecting stdout, and resolve once `test` is happy or the process ends. */
function runWatch(cwd: string, args: string[] = []) {
  const child = spawn(process.execPath, [CLI, 'watch', ...args, '--cwd', cwd]);
  kids.push(child);
  let out = '';
  let err = '';
  child.stdout!.setEncoding('utf8');
  child.stderr!.setEncoding('utf8');
  child.stdout!.on('data', (c: string) => (out += c));
  child.stderr!.on('data', (c: string) => (err += c));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  return {
    child,
    get out() {
      return out;
    },
    get err() {
      return err;
    },
    exited,
    /**
     * Wait until `pred` sees the stdout collected so far, or time out.
     * These tests drive a real child process, so the wait is real time; it is
     * condition-driven and bounded rather than a fixed sleep.
     */
    async until(pred: (s: string) => boolean, ms = 20000): Promise<boolean> {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if (pred(out)) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return false;
    },
    /**
     * Make an edit and wait for the watcher to report it.
     *
     * A recursive fs.watch can miss a write that lands in the moment the
     * watcher is still being set up, so the write is repeated until an update
     * arrives rather than being done once and waited on.
     */
    async edit(write: () => Promise<void>, wanted: number, ms = 20000): Promise<boolean> {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        await write();
        for (let i = 0; i < 20; i++) {
          if (lines(out).length >= wanted) return true;
          await new Promise((r) => setTimeout(r, 50));
        }
      }
      return lines(out).length >= wanted;
    },
  };
}

const lines = (s: string) => s.split('\n').filter((l) => l.trim() !== '');

async function snapshot(root: string): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  async function walk(dir: string) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else m.set(path.relative(root, p).split(path.sep).join('/'), createHash('sha1').update(await readFile(p)).digest('hex'));
    }
  }
  await walk(root);
  return m;
}





describe('startWatch', () => {
  it('creates one watcher per existing folder and never more', async () => {
    const dir = await tmpCopy();
    // The committed fixture has no .specsquad (it is git-ignored), so make one here.
    await mkdir(path.join(dir, '.specsquad'), { recursive: true });
    const { watchFn, made } = fakeWatchFn();
    const h = await startWatch({ root: dir, onFlush: async () => {}, onGone: () => {}, watchFn });
    expect(made).toHaveLength(2);
    h.close();
  });

  it('skips a folder that does not exist rather than throwing', async () => {
    const d = await mkdtemp(path.join(tmpdir(), 'specsquad-watch-bare-'));
    dirs.push(d);
    await mkdir(path.join(d, 'openspec', 'changes'), { recursive: true });
    const { watchFn, made } = fakeWatchFn();
    const h = await startWatch({ root: d, onFlush: async () => {}, onGone: () => {}, watchFn });
    expect(made).toHaveLength(1); // no .specsquad yet
    h.close();
  });
});

describe('watch command', () => {
  it('prints an initial snapshot and updates when a task is ticked', async () => {
    const dir = await tmpCopy();
    const w = runWatch(dir, ['--json']);
    expect(await w.until((s) => lines(s).length >= 1)).toBe(true);
    const first = JSON.parse(lines(w.out)[0]!);
    expect(first.ok).toBe(true);
    expect(first.reason).toBe('initial');
    expect(first.queue[0].changeId).toBe('add-auth');
    expect(first.queue[0].number).toBe('1.2');

    const tasks = path.join(dir, 'openspec', 'changes', 'add-auth', 'tasks.md');
    const ticked = (await readFile(tasks, 'utf8')).replace('- [ ] 1.2', '- [x] 1.2');
    expect(await w.edit(() => writeFile(tasks, ticked), 2)).toBe(true);
    const second = JSON.parse(lines(w.out)[1]!);
    expect(second.ok).toBe(true);
    expect(second.reason).toBe('update');
    expect(second.queue[0].number).toBe('1.3');
  }, 30000);

  it('emits one parseable JSON object per line', async () => {
    const dir = await tmpCopy();
    const w = runWatch(dir, ['--json']);
    expect(await w.until((s) => lines(s).length >= 1)).toBe(true);
    const docs = path.join(dir, 'openspec', 'changes', 'update-docs', 'tasks.md');
    expect(await w.edit(() => writeFile(docs, '## 1. Docs\n- [ ] 1.1 Fix typo in getting started\n- [ ] 1.2 Another doc task\n'), 2)).toBe(true);
    for (const l of lines(w.out)) expect(() => JSON.parse(l)).not.toThrow();
    expect(w.out).not.toContain('\x1b');
  }, 30000);

  it('strips bidi and zero-width characters from --json too', async () => {
    const dir = await tmpCopy();
    await writeFile(
      path.join(dir, 'openspec', 'changes', 'update-docs', 'tasks.md'),
      '## 1. Docs\n- [ ] 1.1 Fix \u202Ereversed\u202C and \u200Bzero\uFEFF width\n',
    );
    const w = runWatch(dir, ['--json']);
    expect(await w.until((s) => lines(s).length >= 1)).toBe(true);
    // JSON.stringify escapes controls but would pass these through as themselves.
    expect(w.out).not.toMatch(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/);
    const text = JSON.parse(lines(w.out)[0]!).queue.map((q: { text: string }) => q.text).join(' ');
    expect(text).toContain('reversed');
  }, 30000);

  it('exits non-zero with a message when the watched tree is deleted', async () => {
    const dir = await tmpCopy();
    const w = runWatch(dir, ['--json']);
    expect(await w.until((s) => lines(s).length >= 1)).toBe(true);
    await rm(path.join(dir, 'openspec', 'changes'), { recursive: true, force: true });
    const code = await Promise.race([w.exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 25000))]);
    expect(code).toBe(1);
    expect(w.err).toContain('no longer exists');
    // It must not have spewed output while the tree churned.
    expect(lines(w.out).length).toBeLessThan(200);
  }, 30000);

  it('exits 2 outside an OpenSpec repo without spinning', async () => {
    const d = await mkdtemp(path.join(tmpdir(), 'specsquad-watch-empty-'));
    dirs.push(d);
    const r = spawnSync(process.execPath, [CLI, 'watch', '--cwd', d], { encoding: 'utf8', timeout: 10000 });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('no openspec/changes folder');
  });

  it('stops when asked, leaving the output it already wrote intact', async () => {
    const dir = await tmpCopy();
    const w = runWatch(dir);
    expect(await w.until((s) => s.includes('watching for changes'))).toBe(true);
    w.child.kill('SIGTERM');
    const code = await Promise.race([w.exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 25000))]);
    expect(code).not.toBe('timeout');
    // On Windows kill() is TerminateProcess, so the handler cannot run and the
    // exit code is null; only where the signal is delivered can we require 0.
    if (process.platform !== 'win32') expect(code).toBe(0);
    expect(w.out).toContain('[initial]');
  }, 30000);

  it('runs its shutdown handler to a clean exit when the signal is delivered', async () => {
    // Windows cannot deliver SIGINT to another process, so drive the same
    // handler the way a console Ctrl-C does: from inside the process.
    const dir = await tmpCopy();
    const script = path.join(dir, 'sigint.mjs');
    await writeFile(
      script,
      [
        `const argv = [${JSON.stringify(CLI)}, 'watch', '--json', '--cwd', ${JSON.stringify(dir)}];`,
        'process.argv = [process.argv[0], ...argv];',
        `await import(${JSON.stringify(pathToFileURL(CLI).href)});`,
        "setTimeout(() => process.emit('SIGINT'), 2500).unref();",
      ].join('\n'),
    );
    const child = spawn(process.execPath, [script]);
    kids.push(child);
    let out = '';
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (c: string) => (out += c));
    const code = await Promise.race([
      new Promise<number | null>((r) => child.on('exit', r)),
      new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 25000)),
    ]);
    expect(code).toBe(0);
    expect(lines(out).length).toBeGreaterThanOrEqual(1);
    for (const l of lines(out)) expect(() => JSON.parse(l)).not.toThrow();
  }, 30000);

  it('neutralises terminal escapes and invisible characters in task text', async () => {
    const dir = await tmpCopy();
    await writeFile(
      path.join(dir, 'openspec', 'changes', 'update-docs', 'tasks.md'),
      '## 1. Docs\n- [ ] 1.1 Fix \x1b[2J\x1b[1;1Htypo\x07 and \u202Ereversed\u202C plus \u200Bzero\n',
    );
    const w = runWatch(dir);
    expect(await w.until((s) => s.includes('[initial]'))).toBe(true);
    expect(w.out).not.toContain('\x1b');
    expect(w.out).not.toContain('\x07');
    expect(w.out).not.toMatch(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\u00ad\ufeff]/);
  }, 30000);

  it('writes nothing to the repo', async () => {
    const dir = await tmpCopy();
    const before = await snapshot(dir);
    const w = runWatch(dir, ['--json']);
    expect(await w.until((s) => lines(s).length >= 1)).toBe(true);
    const tasks = path.join(dir, 'openspec', 'changes', 'add-auth', 'tasks.md');
    const ticked2 = (await readFile(tasks, 'utf8')).replace('- [ ] 1.2', '- [x] 1.2');
    expect(await w.edit(() => writeFile(tasks, ticked2), 2)).toBe(true);
    w.child.kill('SIGTERM');
    await Promise.race([w.exited, new Promise((r) => setTimeout(r, 5000))]);

    const after = await snapshot(dir);
    const changed = [...after].filter(([f, h]) => before.get(f) !== h).map(([f]) => f);
    const removed = [...before.keys()].filter((f) => !after.has(f));
    // Only the file the test itself edited may differ.
    expect(changed).toEqual(['openspec/changes/add-auth/tasks.md']);
    expect(removed).toEqual([]);
  }, 40000);

  it('reports a broken policy as ok:false rather than a stale queue', async () => {
    const dir = await tmpCopy();
    await mkdir(path.join(dir, '.specsquad'), { recursive: true });
    const w = runWatch(dir, ['--json']);
    expect(await w.until((s) => lines(s).length >= 1)).toBe(true);
    const pol = path.join(dir, '.specsquad', 'routing.yaml');
    expect(await w.edit(() => writeFile(pol, 'version: 1\ndefault: nope\ntiers: {}\n'), 2)).toBe(true);
    const last = JSON.parse(lines(w.out).at(-1)!);
    expect(last.ok).toBe(false);
    expect(last.queue).toBeUndefined();
  }, 40000);
});
