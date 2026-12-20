import { describe, expect, it } from 'vitest';
import { cp, readFile, rename, rm, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProjectStore, classifyPath, loadProject, appendDecision, findTask } from '@specsquad/core';
import { mkdtempReal } from '@test/tmp';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic', import.meta.url));

async function withCopy(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtempReal('specsquad-store-');
  await cp(FIXTURE, dir, { recursive: true });
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const strip = (p: Awaited<ReturnType<typeof loadProject>>) => ({ changes: p.changes, queue: p.queue, orphans: p.orphans });

describe('classifyPath', () => {
  it.each([
    ['.specsquad/routing.yaml', 'policy'],
    ['.specsquad\\decisions.jsonl', 'decisions'],
    ['openspec/changes/add-auth/tasks.md', 'change'],
    ['openspec/changes/archive/2026-01-01-x/tasks.md', 'change'],
    ['openspec/changes', 'all'],
    // Merged specs are re-read whole: one edit can add, rename or remove a
    // capability, so there is no smaller unit than the whole tree.
    ['openspec/specs/auth/spec.md', 'all'],
    ['openspec/specs', 'all'],
    ['src/index.ts', 'none'],
  ])('%s -> %s', (p, kind) => expect(classifyPath(p).kind).toBe(kind));
});

describe('ProjectStore', () => {
  it('full load matches loadProject', async () => {
    const store = new ProjectStore(FIXTURE);
    const a = await store.load();
    expect(strip(a!)).toEqual(strip(await loadProject(FIXTURE)));
  });

  it('incremental updates match a fresh full load', async () => {
    await withCopy(async (dir) => {
      const store = new ProjectStore(dir);
      await store.load();

      // tick a task
      const tasksFile = path.join(dir, 'openspec/changes/update-docs/tasks.md');
      await writeFile(tasksFile, (await readFile(tasksFile, 'utf8')).replace('- [ ] 1.1', '- [x] 1.1'));
      let p = await store.applyChanges(['openspec/changes/update-docs/tasks.md']);
      expect(strip(p!)).toEqual(strip(await loadProject(dir)));
      expect(p!.recent[0]).toMatchObject({ kind: 'completed', changeId: 'update-docs' });

      // archive a change (folder move = delete + create)
      await mkdir(path.join(dir, 'openspec/changes/archive'), { recursive: true });
      await rename(path.join(dir, 'openspec/changes/idea-only'), path.join(dir, 'openspec/changes/archive/2026-12-06-idea-only'));
      p = await store.applyChanges(['openspec/changes/idea-only', 'openspec/changes/archive/2026-12-06-idea-only/proposal.md']);
      expect(strip(p!)).toEqual(strip(await loadProject(dir)));

      // override via decisions file
      const t = findTask(p!, 'refactor-core#1.2')!;
      await appendDecision(dir, { by: 't', kind: 'override', taskKey: t.key, tier: 'light' });
      p = await store.applyChanges(['.specsquad/decisions.jsonl']);
      expect(findTask(p!, 'refactor-core#1.2')!.routing.tier).toBe('light');
    });
  });

  it('keeps the last good project and reports an error when the policy breaks, then recovers', async () => {
    await withCopy(async (dir) => {
      const store = new ProjectStore(dir);
      const good = await store.load();
      await mkdir(path.join(dir, '.specsquad'), { recursive: true });
      await writeFile(path.join(dir, '.specsquad/routing.yaml'), 'version: 1\ndefault: nope\ntiers: {}\n');
      const p = await store.applyChanges(['.specsquad/routing.yaml']);
      expect(p).toBe(good);
      expect(store.error?.message).toMatch(/policy is invalid/);
      await rm(path.join(dir, '.specsquad/routing.yaml'));
      await store.applyChanges(['.specsquad/routing.yaml']);
      expect(store.error).toBeUndefined();
    });
  });
});
