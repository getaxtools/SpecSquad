import { afterEach, describe, expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendDecision, findTask, loadProject } from '@specsquad/core';
import { toBoardModel } from '../src/model.js';
import { MAX_EXPANDED, checkOverride, isKnownRef, parseMessage } from '../src/messages.js';

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));
const cards = (m: ReturnType<typeof toBoardModel>) => m.columns.flatMap((c) => c.cards);

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function repo(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), 'specsquad-vs3-'));
  dirs.push(d);
  await cp(FIXTURE, d, { recursive: true });
  return d;
}

describe('toBoardModel expanded', () => {
  it('an empty set loads no tasks but every card keeps its counts', async () => {
    const p = await loadProject(FIXTURE);
    const m = toBoardModel(p, undefined, { expanded: new Set() });
    for (const c of cards(m)) {
      expect(c.tasks).toEqual([]);
      expect(c.tasksLoaded).toBe(false);
    }
    const full = toBoardModel(p);
    for (const c of cards(m)) {
      const f = cards(full).find((x) => x.dir === c.dir)!;
      expect(c.tierCounts).toEqual(f.tierCounts);
      expect(c.total).toBe(f.total);
      expect(c.done).toBe(f.done);
    }
    expect(JSON.stringify(m).length).toBeLessThan(JSON.stringify(full).length);
  });

  it('unknown dirs are ignored; an archived card can be expanded', async () => {
    const p = await loadProject(FIXTURE);
    const archivedDir = p.changes.find((c) => c.archived)!.dir;
    const m = toBoardModel(p, undefined, { expanded: new Set(['../../etc', 'nope', archivedDir]) });
    const loaded = cards(m).filter((c) => c.tasksLoaded).map((c) => c.dir);
    expect(loaded).toEqual([archivedDir]);
    expect(cards(m).find((c) => c.dir === archivedDir)!.tasks.length).toBeGreaterThan(0);
  });

  it('"next" is computed from the whole project, not from expanded cards only', async () => {
    const p = await loadProject(FIXTURE);
    const none = toBoardModel(p, undefined, { expanded: new Set() });
    const all = toBoardModel(p);
    expect(none.next).toEqual(all.next);
    expect(none.next?.ref).toBe('add-auth#1.2');
  });

  it('no project: well-formed empty model whatever the options', () => {
    const m = toBoardModel(undefined, new Error('boom'), { expanded: new Set(['x']) });
    expect(cards(m)).toEqual([]);
    expect(m.error).toBe('boom');
  });

  it('a task in a collapsed card does not leak who/when of its override', async () => {
    const d = await repo();
    const t = findTask(await loadProject(d), 'refactor-core#1.2')!;
    await appendDecision(d, { by: 'sam', kind: 'override', taskKey: t.key, tier: 'light' });
    const m = toBoardModel(await loadProject(d), undefined, { expanded: new Set() });
    expect(JSON.stringify(m)).not.toContain('sam');
    // but the card still counts it under its overridden tier
    expect(cards(m).find((c) => c.id === 'refactor-core')!.tierCounts).toEqual({ light: 1, heavy: 1 });
  });
});

describe('override who/when', () => {
  it('shows the latest override, and nothing after a clear', async () => {
    const d = await repo();
    const t = findTask(await loadProject(d), 'refactor-core#1.2')!;
    const get = async () => {
      const task = cards(toBoardModel(await loadProject(d))).find((c) => c.id === 'refactor-core')!.tasks.find((x) => x.number === '1.2')!;
      return task;
    };
    await appendDecision(d, { by: 'sam', kind: 'override', taskKey: t.key, tier: 'light', ts: '2026-12-06T10:00:00Z' });
    await appendDecision(d, { by: 'kim', kind: 'override', taskKey: t.key, tier: 'heavy', ts: '2026-12-06T11:00:00Z' });
    expect(await get()).toMatchObject({ tier: 'heavy', source: 'override', overriddenBy: 'kim', overriddenAt: '2026-12-06T11:00:00Z' });
    await appendDecision(d, { by: 'kim', kind: 'clear', taskKey: t.key });
    const cleared = await get();
    expect(cleared.source).not.toBe('override');
    expect(cleared).not.toHaveProperty('overriddenBy');
    expect(cleared).not.toHaveProperty('overriddenAt');
  });

  it('an override whose tier is gone from the policy shows no override attribution', async () => {
    const d = await repo();
    const t = findTask(await loadProject(d), 'refactor-core#1.2')!;
    await appendDecision(d, { by: 'sam', kind: 'override', taskKey: t.key, tier: 'critical' });
    await mkdir(path.join(d, '.specsquad'), { recursive: true });
    await writeFile(path.join(d, '.specsquad/routing.yaml'), 'version: 1\ndefault: standard\ntiers:\n  standard: { model: sonnet, effort: medium }\n');
    const task = cards(toBoardModel(await loadProject(d))).find((c) => c.id === 'refactor-core')!.tasks.find((x) => x.number === '1.2')!;
    expect(task.source).toBe('default');
    expect(task).not.toHaveProperty('overriddenBy');
  });

  it('only override-sourced tasks carry attribution', async () => {
    const p = await loadProject(FIXTURE);
    for (const c of cards(toBoardModel(p))) for (const t of c.tasks) expect(t).not.toHaveProperty('overriddenBy');
  });
});

describe('isKnownRef (now project based)', () => {
  it('accepts exact refs and unnumbered keys; rejects prefixes, empties and prototype names', async () => {
    const p = await loadProject(FIXTURE);
    expect(isKnownRef(p, 'add-auth#1.2')).toBe(true);
    expect(isKnownRef(p, 'add-auth#1')).toBe(false);
    expect(isKnownRef(p, 'add-auth#1.2 ')).toBe(false);
    expect(isKnownRef(p, 'ADD-AUTH#1.2')).toBe(false);
    expect(isKnownRef(p, '')).toBe(false);
    for (const r of ['__proto__', 'constructor', 'toString']) expect(isKnownRef(p, r)).toBe(false);
    expect(isKnownRef(undefined, 'add-auth#1.2')).toBe(false);
    const key = findTask(p, 'add-auth#1.2')!.key;
    expect(isKnownRef(p, key)).toBe(false); // numbered tasks are known by ref, not by key
    expect(isKnownRef(p, key.slice(0, 8))).toBe(false);
  });

  it('unnumbered tasks are known by their full key only', async () => {
    const d = await repo();
    await mkdir(path.join(d, 'openspec/changes/loose'), { recursive: true });
    await writeFile(path.join(d, 'openspec/changes/loose/tasks.md'), '- [ ] Do the loose thing\n- [ ] Another loose thing\n');
    const p = await loadProject(d);
    const loose = p.changes.find((c) => c.id === 'loose')!;
    expect(loose.tasks.length).toBe(2);
    for (const t of loose.tasks) {
      expect(t.number).toBe('');
      expect(isKnownRef(p, t.key)).toBe(true);
      expect(isKnownRef(p, t.key.slice(0, 10))).toBe(false);
    }
  });

  it('refs of archived tasks are known (the board shows them)', async () => {
    const p = await loadProject(FIXTURE);
    expect(isKnownRef(p, 'initial-setup#1.1')).toBe(true);
  });
});

describe('checkOverride more', () => {
  it('a no-op (same tier) and a clear on a task with no override are both accepted', async () => {
    const p = await loadProject(FIXTURE);
    const t = findTask(p, 'refactor-core#1.2')!;
    expect(checkOverride(p, { type: 'override', key: t.key, tier: t.routing.tier })).toMatchObject({ ok: true });
    expect(checkOverride(p, { type: 'override', key: t.key, tier: null })).toMatchObject({ ok: true });
  });

  it('refuses refs (change#number) as keys, and empty/odd keys', async () => {
    const p = await loadProject(FIXTURE);
    for (const key of ['refactor-core#1.2', 'x', '__proto__', 'constructor']) {
      expect(checkOverride(p, { type: 'override', key, tier: 'light' }), key).toEqual({ ok: false, reason: 'unknown task' });
    }
  });

  it('a tier is checked against the project policy, case-sensitively', async () => {
    const p = await loadProject(FIXTURE);
    const t = findTask(p, 'refactor-core#1.2')!;
    expect(checkOverride(p, { type: 'override', key: t.key, tier: 'Light' })).toEqual({ ok: false, reason: 'unknown tier' });
    expect(checkOverride(p, { type: 'override', key: t.key, tier: 'critical' })).toMatchObject({ ok: true });
  });

  it('an archived task is refused even when clearing', async () => {
    const p = await loadProject(FIXTURE);
    const archived = p.changes.find((c) => c.archived)!.tasks[0]!;
    expect(checkOverride(p, { type: 'override', key: archived.key, tier: null })).toEqual({ ok: false, reason: 'task is archived' });
  });
});

describe('parseMessage more', () => {
  it('expand accepts an empty list and exactly MAX_EXPANDED dirs; rejects over-long names', () => {
    expect(parseMessage({ type: 'expand', dirs: [] })).toEqual({ type: 'expand', dirs: [] });
    expect(parseMessage({ type: 'expand', dirs: Array.from({ length: MAX_EXPANDED }, (_, i) => `d${i}`) })).toMatchObject({ type: 'expand' });
    expect(parseMessage({ type: 'expand', dirs: ['x'.repeat(301)] })).toBeUndefined();
    expect(parseMessage({ type: 'expand', dirs: [''] })).toBeUndefined();
    expect(parseMessage({ type: 'expand' })).toBeUndefined();
    expect(parseMessage({ type: 'expand', dirs: null })).toBeUndefined();
  });

  it('override: key and tier length limits, wrong types, undefined tier', () => {
    expect(parseMessage({ type: 'override', key: 'k'.repeat(250), tier: 'light' })).toBeDefined();
    expect(parseMessage({ type: 'override', key: 'k'.repeat(251), tier: 'light' })).toBeUndefined();
    expect(parseMessage({ type: 'override', key: 'k', tier: 'a'.repeat(32) })).toBeDefined();
    expect(parseMessage({ type: 'override', key: 'k', tier: 'a'.repeat(33) })).toBeUndefined();
    expect(parseMessage({ type: 'override', key: 'k', tier: undefined })).toBeUndefined();
    expect(parseMessage({ type: 'override', key: 'k', tier: '' })).toBeUndefined();
    expect(parseMessage({ type: 'override', key: 'k', tier: 5 })).toBeUndefined();
    expect(parseMessage({ type: 'override', key: 7, tier: 'light' })).toBeUndefined();
    expect(parseMessage({ type: 'override', key: 'k', tier: ['light'] })).toBeUndefined();
  });

  it('extra properties on a message are dropped, not forwarded', () => {
    const m = parseMessage({ type: 'override', key: 'k', tier: 'light', file: '/etc/passwd', __proto__: { x: 1 } });
    expect(m).toEqual({ type: 'override', key: 'k', tier: 'light' });
  });
});
