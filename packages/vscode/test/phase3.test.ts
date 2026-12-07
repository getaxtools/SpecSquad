import { describe, expect, it } from 'vitest';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendDecision, findTask, loadProject } from '@specsquad/core';
import { toBoardModel } from '../src/model.js';
import { checkOverride, parseMessage, MAX_EXPANDED } from '../src/messages.js';

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));
const cards = (m: ReturnType<typeof toBoardModel>) => m.columns.flatMap((c) => c.cards);

describe('lazy task payload', () => {
  it('sends tasks only for expanded cards but keeps counts for all', async () => {
    const p = await loadProject(FIXTURE);
    const m = toBoardModel(p, undefined, { expanded: new Set(['openspec/changes/add-auth']) });
    for (const c of cards(m)) {
      if (c.id === 'add-auth') expect(c.tasks).toHaveLength(4);
      else expect(c.tasks).toEqual([]);
      expect(c.tasksLoaded).toBe(c.id === 'add-auth');
    }
    expect(cards(m).find((c) => c.id === 'refactor-core')!.tierCounts).toEqual({ heavy: 1, standard: 1 });
    expect(m.next?.ref).toBe('add-auth#1.2');
    expect(cards(toBoardModel(p)).every((c) => c.tasksLoaded)).toBe(true);
  });

  it('marks overrides with who and when', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'specsquad-ov-'));
    try {
      await cp(FIXTURE, dir, { recursive: true });
      const t = findTask(await loadProject(dir), 'refactor-core#1.2')!;
      await appendDecision(dir, { by: 'sam', kind: 'override', taskKey: t.key, tier: 'light', ts: '2026-12-06T10:00:00Z' });
      const m = toBoardModel(await loadProject(dir));
      const task = cards(m).find((c) => c.id === 'refactor-core')!.tasks.find((x) => x.number === '1.2')!;
      expect(task).toMatchObject({ tier: 'light', source: 'override', overriddenBy: 'sam', overriddenAt: '2026-12-06T10:00:00Z' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('expand and override messages', () => {
  it('parses expand and override, rejecting bad shapes', () => {
    expect(parseMessage({ type: 'expand', dirs: ['a', 'a', 'b'] })).toEqual({ type: 'expand', dirs: ['a', 'b'] });
    expect(parseMessage({ type: 'override', key: 'k', tier: 'light' })).toEqual({ type: 'override', key: 'k', tier: 'light' });
    expect(parseMessage({ type: 'override', key: 'k', tier: null })).toEqual({ type: 'override', key: 'k', tier: null });
    for (const bad of [
      { type: 'expand', dirs: 'a' },
      { type: 'expand', dirs: [1] },
      { type: 'expand', dirs: Array.from({ length: MAX_EXPANDED + 1 }, (_, i) => `d${i}`) },
      { type: 'override', key: 'k' },
      { type: 'override', key: 'k', tier: 'Light' },
      { type: 'override', key: 'k', tier: '__proto__' },
      { type: 'override', key: '', tier: 'light' },
    ]) {
      expect(parseMessage(bad), JSON.stringify(bad).slice(0, 60)).toBeUndefined();
    }
  });

  it('checkOverride accepts only exact keys of active tasks and policy tiers', async () => {
    const p = await loadProject(FIXTURE);
    const t = findTask(p, 'refactor-core#1.2')!;
    expect(checkOverride(p, { type: 'override', key: t.key, tier: 'light' })).toEqual({ ok: true, changeId: 'refactor-core', from: 'standard' });
    expect(checkOverride(p, { type: 'override', key: t.key, tier: null }).ok).toBe(true);
    expect(checkOverride(p, { type: 'override', key: t.key.slice(0, 8), tier: 'light' })).toEqual({ ok: false, reason: 'unknown task' });
    expect(checkOverride(p, { type: 'override', key: t.key, tier: 'constructor' })).toEqual({ ok: false, reason: 'unknown tier' });
    expect(checkOverride(p, { type: 'override', key: t.key, tier: 'gold' })).toEqual({ ok: false, reason: 'unknown tier' });
    const archived = p.changes.find((c) => c.archived)!.tasks[0]!;
    expect(checkOverride(p, { type: 'override', key: archived.key, tier: 'light' })).toEqual({ ok: false, reason: 'task is archived' });
    expect(checkOverride(undefined, { type: 'override', key: t.key, tier: 'light' }).ok).toBe(false);
  });
});
