import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { loadProject } from '@specsquad/core';
import { toBoardModel, MAX_ARCHIVED_CARDS } from '../src/model.js';
import { isKnownRef, parseMessage, resolveOpenTarget } from '../src/messages.js';

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));

describe('toBoardModel', () => {
  it('puts every change in its column with files, tier counts and the next task', async () => {
    const m = toBoardModel(await loadProject(FIXTURE));
    const byCol = Object.fromEntries(m.columns.map((c) => [c.status, c.cards.map((x) => x.id)]));
    expect(byCol).toEqual({
      proposed: ['idea-only'],
      ready: ['refactor-core', 'update-docs'],
      in_progress: ['add-auth'],
      review: [],
      done: [],
      archived: ['initial-setup'],
    });
    const auth = m.columns.find((c) => c.status === 'in_progress')!.cards[0]!;
    expect(auth.files.map((f) => f.label)).toEqual(['proposal', 'design', 'tasks', 'spec: auth']);
    expect(auth.tierCounts).toEqual({ heavy: 2, critical: 1 });
    expect(auth.tasks.find((t) => t.number === '1.2')!.next).toBe(true);
    expect(m.next).toMatchObject({ ref: 'add-auth#1.2', tier: 'heavy' });
    expect(m.policySource).toBe('builtin');
    expect(JSON.parse(JSON.stringify(m))).toEqual(m); // serialisable for postMessage
  });

  it('shows an error model when there is no project', () => {
    const m = toBoardModel(undefined, new Error('routing policy is invalid'));
    expect(m.error).toMatch(/invalid/);
    expect(m.columns.every((c) => c.cards.length === 0)).toBe(true);
  });

  it('caps archived cards, newest first', async () => {
    const p = await loadProject(FIXTURE);
    const base = p.changes.find((c) => c.archived)!;
    p.changes = Array.from({ length: MAX_ARCHIVED_CARDS + 5 }, (_, i) => ({ ...base, id: `a${i}`, dir: `d${i}`, archivedAt: `2026-01-${String(i + 1).padStart(2, '0')}` }));
    const col = toBoardModel(p).columns.find((c) => c.status === 'archived')!;
    expect(col.cards).toHaveLength(MAX_ARCHIVED_CARDS);
    expect(col.hidden).toBe(5);
    expect(col.cards[0]!.archivedAt).toBe('2026-01-25');
  });
});

describe('webview messages', () => {
  it('parses valid messages and drops anything else', () => {
    expect(parseMessage({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(parseMessage({ type: 'open', dir: 'x', file: 'tasks', line: 3 })).toEqual({ type: 'open', dir: 'x', file: 'tasks', line: 3 });
    for (const bad of [null, 'open', {}, { type: 'eval' }, { type: 'open', dir: 'x', file: 'secrets' }, { type: 'open', dir: '', file: 'tasks' }, { type: 'open', dir: 'x', file: 'tasks', line: -1 }, { type: 'open', dir: 'x', file: 'tasks', line: 1.5 }, { type: 'copy', ref: 5 }]) {
      expect(parseMessage(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it('resolves files only from the board model', async () => {
    const p = await loadProject(FIXTURE);
    const m = toBoardModel(p);
    const dir = 'openspec/changes/add-auth';
    expect(resolveOpenTarget(m, { type: 'open', dir, file: 'design' })).toBe(`${dir}/design.md`);
    expect(resolveOpenTarget(m, { type: 'open', dir, file: 'spec', capability: 'auth' })).toBe(`${dir}/specs/auth/spec.md`);
    expect(resolveOpenTarget(m, { type: 'open', dir, file: 'spec', capability: '../../..' })).toBeUndefined();
    expect(resolveOpenTarget(m, { type: 'open', dir: '../../etc', file: 'tasks' })).toBeUndefined();
    expect(resolveOpenTarget(m, { type: 'open', dir: 'openspec/changes/idea-only', file: 'design' })).toBeUndefined();
    expect(isKnownRef(p, 'add-auth#1.2')).toBe(true);
    expect(isKnownRef(p, 'rm -rf /')).toBe(false);
  });
});
