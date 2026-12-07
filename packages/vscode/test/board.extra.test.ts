import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendDecision, loadProject } from '@specsquad/core';
import { COLUMNS, taskRef, toBoardModel, type BoardModel } from '../src/model.js';
import { isKnownRef, parseMessage, resolveOpenTarget } from '../src/messages.js';

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));
let dir: string;

const w = async (rel: string, text: string) => {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
};
const col = (m: BoardModel, s: string) => m.columns.find((c) => c.status === s)!;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'specsquad-board-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('toBoardModel edge cases', () => {
  it('empty repo (no openspec): six empty columns, a warning, no next', async () => {
    const m = toBoardModel(await loadProject(dir));
    expect(m.columns.map((c) => c.status)).toEqual(COLUMNS.map((c) => c.status));
    expect(m.columns.every((c) => c.cards.length === 0 && c.hidden === 0)).toBe(true);
    expect(m.next).toBeUndefined();
    expect(m.warnings.some((x) => x.includes('no openspec/ folder found'))).toBe(true);
    expect(m.tiers).toEqual(['light', 'standard', 'heavy', 'critical']);
    expect(m.error).toBeUndefined();
  });

  it('repo with an empty changes folder', async () => {
    await mkdir(path.join(dir, 'openspec/changes'), { recursive: true });
    const m = toBoardModel(await loadProject(dir));
    expect(m.columns.flatMap((c) => c.cards)).toEqual([]);
    expect(m.warnings).toEqual([]);
  });

  it('undefined project without error has no error field; with a project and an error both show', async () => {
    expect(toBoardModel(undefined)).not.toHaveProperty('error');
    const p = await loadProject(FIXTURE);
    const m = toBoardModel(p, new Error('policy broke'));
    expect(m.error).toBe('policy broke');
    expect(m.columns.flatMap((c) => c.cards).length).toBeGreaterThan(0); // last good board stays visible
  });

  it('review and done columns: all-done heavy change is in review until a passing review record', async () => {
    await w('openspec/changes/ship-it/proposal.md', '# s\n');
    await w('openspec/changes/ship-it/tasks.md', '## 1. A\n- [x] 1.1 Add auth middleware\n- [x] 1.2 Fix typo in docs\n');
    await w('openspec/changes/trivial/proposal.md', '# t\n');
    await w('openspec/changes/trivial/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    let m = toBoardModel(await loadProject(dir));
    expect(col(m, 'review').cards.map((c) => c.id)).toEqual(['ship-it']);
    expect(col(m, 'done').cards.map((c) => c.id)).toEqual(['trivial']);
    expect(col(m, 'review').cards[0]!.tierCounts).toEqual({}); // everything done
    await appendDecision(dir, { by: 't', kind: 'review', changeId: 'ship-it', outcome: 'pass' });
    m = toBoardModel(await loadProject(dir));
    expect(col(m, 'review').cards).toEqual([]);
    expect(col(m, 'done').cards.map((c) => c.id).sort()).toEqual(['ship-it', 'trivial']);
    await appendDecision(dir, { by: 't', kind: 'review', changeId: 'ship-it', outcome: 'fail' });
    m = toBoardModel(await loadProject(dir));
    expect(col(m, 'review').cards.map((c) => c.id)).toEqual(['ship-it']);
  });

  it('tier counts ignore done tasks and sum to the open task count', async () => {
    await cp(FIXTURE, dir, { recursive: true });
    const p = await loadProject(dir);
    const m = toBoardModel(p);
    for (const card of m.columns.flatMap((c) => c.cards)) {
      const open = card.tasks.filter((t) => !t.done).length;
      expect(Object.values(card.tierCounts).reduce((a, b) => a + b, 0), card.id).toBe(open);
    }
    const auth = m.columns.flatMap((c) => c.cards).find((c) => c.id === 'add-auth')!;
    expect(auth.tasks.find((t) => t.number === '1.1')!.done).toBe(true);
    expect(auth.total).toBe(4);
    expect(auth.done).toBe(1);
    // archived cards: all done -> no counts
    expect(col(m, 'archived').cards[0]!.tierCounts).toEqual({});
  });

  it('task refs without a number fall back to the key, and are known refs', async () => {
    await w('openspec/changes/loose/proposal.md', '# l\n');
    await w('openspec/changes/loose/tasks.md', '- [ ] Fix typo in the readme\n- [ ] 2.1 Numbered one\n');
    const p = await loadProject(dir);
    const m = toBoardModel(p);
    const card = col(m, 'ready').cards[0]!;
    const [a, b] = card.tasks;
    expect(a!.number).toBe('');
    expect(a!.ref).toBe(a!.key);
    expect(a!.ref).toMatch(/^loose:/);
    expect(b!.ref).toBe('loose#2.1');
    expect(isKnownRef(p, a!.ref)).toBe(true);
    expect(isKnownRef(p, 'loose#2.1')).toBe(true);
    expect(m.next!.ref).toBe(a!.key);
    expect(taskRef('c', '', 'k')).toBe('k');
    expect(taskRef('c', '1.2', 'k')).toBe('c#1.2');
  });

  it('files: no tasks -> no tasks link; spec capabilities de-duplicated; design only when present', async () => {
    await w('openspec/changes/specs-only/proposal.md', '# s\n');
    await w('openspec/changes/specs-only/specs/billing/spec.md', '## ADDED Requirements\n### Requirement: A\nx SHALL y.\n### Requirement: B\nx SHALL z.\n');
    await w('openspec/changes/specs-only/specs/auth/spec.md', '## MODIFIED Requirements\n### Requirement: C\nx SHALL w.\n');
    const m = toBoardModel(await loadProject(dir));
    const card = col(m, 'proposed').cards[0]!;
    expect(card.files.map((f) => f.label)).toEqual(['proposal', 'spec: auth', 'spec: billing']);
  });

  it('archived card order is stable for equal dates and archived-without-date sort last', async () => {
    await w('openspec/changes/archive/2026-05-01-b/proposal.md', '#');
    await w('openspec/changes/archive/2026-05-01-a/proposal.md', '#');
    await w('openspec/changes/archive/nodate/proposal.md', '#');
    const m = toBoardModel(await loadProject(dir));
    expect(col(m, 'archived').cards.map((c) => c.id)).toEqual(['a', 'b', 'nodate']);
  });

  it('model is plain JSON (no Map/Set/undefined) after a roundtrip, with card dirs unique', async () => {
    await cp(FIXTURE, dir, { recursive: true });
    const m = toBoardModel(await loadProject(dir));
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
    const dirs = m.columns.flatMap((c) => c.cards.map((x) => x.dir));
    expect(new Set(dirs).size).toBe(dirs.length);
  });
});

describe('parseMessage hardening', () => {
  it('strips unknown keys so nothing extra reaches the host', () => {
    expect(parseMessage({ type: 'ready', evil: 1 })).toEqual({ type: 'ready' });
    expect(parseMessage({ type: 'open', dir: 'd', file: 'tasks', command: 'rm -rf', path: '/etc/passwd' })).toEqual({ type: 'open', dir: 'd', file: 'tasks' });
    expect(parseMessage({ type: 'copy', ref: 'a#1', extra: true })).toEqual({ type: 'copy', ref: 'a#1' });
  });

  it('prototype-ish JSON inputs are rejected or harmless', () => {
    const proto = JSON.parse('{"type":"open","__proto__":{"dir":"x","file":"tasks"}}');
    expect(parseMessage(proto)).toBeUndefined(); // dir/file must be own properties of the message
    const polluted = JSON.parse('{"type":"open","dir":"x","file":"tasks","__proto__":{"capability":"../..","isAdmin":true}}');
    const r = parseMessage(polluted) as Record<string, unknown>;
    expect(r).toEqual({ type: 'open', dir: 'x', file: 'tasks' });
    expect(r.isAdmin).toBeUndefined();
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
    expect(parseMessage(JSON.parse('{"__proto__":{"type":"ready"}}'))).toBeUndefined();
    expect(parseMessage(JSON.parse('{"constructor":{"prototype":{"type":"ready"}}}'))).toBeUndefined();
    for (const t of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'READY', 'ready ', ['ready'], { toString: () => 'ready' }, 0, null, true]) {
      expect(parseMessage({ type: t }), String(t)).toBeUndefined();
    }
    expect(parseMessage({ type: 'open', dir: 'x', file: 'constructor' })).toBeUndefined();
    expect(parseMessage({ type: 'open', dir: 'x', file: ['tasks'] })).toBeUndefined();
    expect(parseMessage({ type: 'open', dir: ['x'], file: 'tasks' })).toBeUndefined();
    expect(parseMessage({ type: 'open', dir: { toString: () => 'x' }, file: 'tasks' })).toBeUndefined();
  });

  it('non-object payloads', () => {
    for (const v of [undefined, null, 0, 1, '', 'ready', true, [], [{ type: 'ready' }], () => 1, Symbol('x')]) {
      expect(parseMessage(v as unknown)).toBeUndefined();
    }
  });

  it('length and number limits', () => {
    expect(parseMessage({ type: 'open', dir: 'x'.repeat(300), file: 'tasks' })).toBeDefined();
    expect(parseMessage({ type: 'open', dir: 'x'.repeat(301), file: 'tasks' })).toBeUndefined();
    expect(parseMessage({ type: 'open', dir: 'x', file: 'spec', capability: 'c'.repeat(100) })).toBeDefined();
    expect(parseMessage({ type: 'open', dir: 'x', file: 'spec', capability: 'c'.repeat(101) })).toBeUndefined();
    expect(parseMessage({ type: 'open', dir: 'x', file: 'spec', capability: '' })).toBeUndefined();
    expect(parseMessage({ type: 'open', dir: 'x', file: 'spec', capability: null })).toBeUndefined();
    expect(parseMessage({ type: 'open', dir: 'x', file: 'tasks', line: 1 })).toMatchObject({ line: 1 });
    expect(parseMessage({ type: 'open', dir: 'x', file: 'tasks', line: 1_000_000 })).toMatchObject({ line: 1_000_000 });
    for (const line of [0, -1, 1_000_001, NaN, Infinity, '3', null, 2 ** 53]) {
      expect(parseMessage({ type: 'open', dir: 'x', file: 'tasks', line }), String(line)).toBeUndefined();
    }
    expect(parseMessage({ type: 'copy', ref: 'r'.repeat(250) })).toBeDefined();
    expect(parseMessage({ type: 'copy', ref: 'r'.repeat(251) })).toBeUndefined();
    expect(parseMessage({ type: 'copy', ref: '' })).toBeUndefined();
    expect(parseMessage({ type: 'copy' })).toBeUndefined();
  });
});

describe('resolveOpenTarget / isKnownRef hardening', () => {
  async function board() {
    await cp(FIXTURE, dir, { recursive: true });
    return toBoardModel(await loadProject(dir));
  }

  it('capability with path separators never resolves', async () => {
    const m = await board();
    const base = { type: 'open' as const, dir: 'openspec/changes/add-auth', file: 'spec' as const };
    for (const capability of ['auth/../auth', 'auth/', '/auth', '..\\auth', 'auth\\', '../add-auth/specs/auth', 'AUTH', 'auth ', 'a/b']) {
      expect(resolveOpenTarget(m, { ...base, capability }), capability).toBeUndefined();
    }
    expect(resolveOpenTarget(m, base)).toBeUndefined(); // spec without capability
    expect(resolveOpenTarget(m, { ...base, capability: 'auth' })).toBe('openspec/changes/add-auth/specs/auth/spec.md');
  });

  it('dir must equal a card dir exactly (no normalisation tricks)', async () => {
    const m = await board();
    for (const dir of ['openspec/changes/add-auth/', 'openspec/changes/./add-auth', 'openspec\\changes\\add-auth', 'OPENSPEC/changes/add-auth', 'openspec/changes/add-auth/../add-auth', '__proto__', 'constructor', '']) {
      expect(resolveOpenTarget(m, { type: 'open', dir, file: 'tasks' }), dir).toBeUndefined();
    }
    expect(resolveOpenTarget(m, { type: 'open', dir: 'openspec/changes/add-auth', file: 'tasks' })).toBe('openspec/changes/add-auth/tasks.md');
  });

  it('only offered files resolve: no tasks link without tasks, no design without design.md', async () => {
    const m = await board();
    expect(resolveOpenTarget(m, { type: 'open', dir: 'openspec/changes/idea-only', file: 'tasks' })).toBeUndefined();
    expect(resolveOpenTarget(m, { type: 'open', dir: 'openspec/changes/idea-only', file: 'proposal' })).toBe('openspec/changes/idea-only/proposal.md');
    expect(resolveOpenTarget(m, { type: 'open', dir: 'openspec/changes/archive/2026-11-01-initial-setup', file: 'tasks' })).toBe('openspec/changes/archive/2026-11-01-initial-setup/tasks.md');
  });

  it('archived cards hidden by the cap cannot be opened', async () => {
    const p = await loadProject(FIXTURE);
    const base = p.changes.find((c) => c.archived)!;
    p.changes = Array.from({ length: 22 }, (_, i) => ({ ...base, id: `a${i}`, dir: `d${i}`, archivedAt: `2026-01-${String(i + 1).padStart(2, '0')}` }));
    const m = toBoardModel(p);
    expect(resolveOpenTarget(m, { type: 'open', dir: 'd21', file: 'tasks' })).toBe('d21/tasks.md');
    expect(resolveOpenTarget(m, { type: 'open', dir: 'd0', file: 'tasks' })).toBeUndefined();
  });

  it('isKnownRef rejects prototype names, near matches and non-strings', async () => {
    const p = await loadProject(FIXTURE);
    for (const r of ['constructor', '__proto__', 'add-auth#1.2 ', 'ADD-AUTH#1.2', 'add-auth#1', 'add-auth#', '', 'add-auth#1.2\n']) {
      expect(isKnownRef(p, r), JSON.stringify(r)).toBe(false);
    }
    expect(isKnownRef(p, 'add-auth#1.2')).toBe(true);
    expect(isKnownRef(p, 'add-auth#1.1')).toBe(true); // done tasks are still copyable
    expect(isKnownRef(undefined, 'add-auth#1.2')).toBe(false);
  });
});
