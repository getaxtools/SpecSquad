import { describe, expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProjectStore, appendDecision, buildRecent, classifyPath, findTask, loadProject, type Project } from '@specsquad/core';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic', import.meta.url));

async function withCopy(fn: (dir: string) => Promise<void>, fixture = FIXTURE) {
  const dir = await mkdtemp(path.join(tmpdir(), 'specsquad-inc-'));
  await cp(fixture, dir, { recursive: true });
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const w = async (dir: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
};

/** Everything except `recent` (which carries session-only "completed" events). */
const view = (p: Project) => {
  const { recent: _r, ...rest } = p;
  return rest;
};
const persistedRecent = (p: Project) => p.recent.filter((r) => r.kind !== 'completed');

async function expectFresh(store: ProjectStore, dir: string, label: string) {
  const fresh = await loadProject(dir);
  expect(store.error, label).toBeUndefined();
  expect(view(store.project!), label).toEqual(view(fresh));
  expect(persistedRecent(store.project!), label).toEqual(persistedRecent(fresh));
}

describe('ProjectStore incremental == fresh load', () => {
  it('new change folder created', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await w(dir, 'openspec/changes/add-foo/proposal.md', '# Foo\n');
      await w(dir, 'openspec/changes/add-foo/tasks.md', '## 1. A\n- [ ] 1.1 Add payment webhook\n');
      await s.applyChanges(['openspec/changes/add-foo/proposal.md']);
      await expectFresh(s, dir, 'created');
      expect(s.project!.changes.some((c) => c.id === 'add-foo')).toBe(true);
    });
  });

  it('change folder deleted', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await rm(path.join(dir, 'openspec/changes/update-docs'), { recursive: true });
      await s.applyChanges(['openspec/changes/update-docs']);
      await expectFresh(s, dir, 'deleted');
      expect(s.project!.changes.some((c) => c.id === 'update-docs')).toBe(false);
    });
  });

  it('tasks.md deleted', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await rm(path.join(dir, 'openspec/changes/update-docs/tasks.md'));
      await s.applyChanges(['openspec/changes/update-docs/tasks.md']);
      await expectFresh(s, dir, 'tasks deleted');
      expect(s.project!.changes.find((c) => c.id === 'update-docs')!.status).toBe('proposed');
    });
  });

  it('spec delta added', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await w(dir, 'openspec/changes/update-docs/specs/billing/spec.md', '## ADDED Requirements\n### Requirement: Invoice\nThe system SHALL invoice.\n');
      await s.applyChanges(['openspec/changes/update-docs/specs/billing/spec.md']);
      await expectFresh(s, dir, 'delta');
      expect(s.project!.changes.find((c) => c.id === 'update-docs')!.deltas.length).toBeGreaterThan(0);
    });
  });

  it('design.md path edited changes routing exactly like a fresh load', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await w(dir, 'openspec/changes/add-auth/design.md', '# Design\n\nTouches `docs/readme.md` only.\n');
      await s.applyChanges(['openspec/changes/add-auth/design.md']);
      await expectFresh(s, dir, 'design');
    });
  });

  it('policy edited (tiers change)', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await w(dir, '.specsquad/routing.yaml', 'version: 1\ndefault: big\ntiers:\n  small: { model: haiku, effort: low }\n  big: { model: opus, effort: max }\nrules:\n  - tier: small\n    when: { text_any: [docs] }\n');
      await s.applyChanges(['.specsquad/routing.yaml']);
      await expectFresh(s, dir, 'policy');
      expect(s.project!.policySource).toBe('file');
      expect(Object.keys(s.project!.policy.tiers)).toEqual(['small', 'big']);
    });
  });

  it('decisions appended (override, review, run)', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      const t = findTask(s.project!, 'refactor-core#1.2')!;
      await appendDecision(dir, { by: 't', kind: 'override', taskKey: t.key, tier: 'light' });
      await appendDecision(dir, { by: 't', kind: 'run', taskKey: t.key, changeId: 'refactor-core', tier: 'light' });
      await appendDecision(dir, { by: 't', kind: 'review', changeId: 'add-auth', outcome: 'pass' });
      await s.applyChanges(['.specsquad/decisions.jsonl']);
      await expectFresh(s, dir, 'decisions');
      expect(persistedRecent(s.project!).map((r) => r.kind).sort()).toEqual(['archived', 'review', 'run']);
    });
  });

  it('archive folder renamed', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      const a = 'openspec/changes/archive/2026-11-01-initial-setup';
      const b = 'openspec/changes/archive/2026-11-02-initial-setup';
      await rename(path.join(dir, a), path.join(dir, b));
      await s.applyChanges([a, b + '/tasks.md']);
      await expectFresh(s, dir, 'archive rename');
      expect(s.project!.changes.find((c) => c.archived)!.archivedAt).toBe('2026-11-02');
    });
  });

  it('active change moved into archive', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await rename(path.join(dir, 'openspec/changes/update-docs'), path.join(dir, 'openspec/changes/archive/2026-12-01-update-docs'));
      await s.applyChanges(['openspec/changes/update-docs', 'openspec/changes/archive/2026-12-01-update-docs']);
      await expectFresh(s, dir, 'archive move');
    });
  });

  it('mixed batch with unknown paths', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await w(dir, 'openspec/changes/update-docs/tasks.md', '## 1. D\n- [x] 1.1 Fix typo in getting started\n- [ ] 1.2 Add FAQ section [tier:standard]\n');
      await w(dir, 'openspec/changes/new-one/proposal.md', '# n\n');
      await rm(path.join(dir, 'openspec/changes/idea-only'), { recursive: true });
      await appendDecision(dir, { by: 't', kind: 'override', taskKey: findTask(s.project!, 'refactor-core#1.1')!.key, tier: 'light' });
      await s.applyChanges([
        'src/index.ts',
        'README.md',
        'openspec/changes/update-docs/tasks.md',
        'openspec/specs/auth/spec.md',
        'openspec/changes/new-one/proposal.md',
        'openspec/changes/idea-only/proposal.md',
        '.specsquad/decisions.jsonl',
        '.git/HEAD',
      ]);
      await expectFresh(s, dir, 'mixed');
    });
  });

  it('only unknown paths: returns same project object, nothing reloaded', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      const p = await s.load();
      await w(dir, 'openspec/changes/update-docs/tasks.md', '## 1. D\n- [x] 1.1 Fix typo in getting started\n');
      expect(await s.applyChanges(['src/a.ts', 'node_modules/x/y.js', 'openspec/specs/auth/spec.md'])).toBe(p);
      expect(await s.applyChanges([])).toBe(p);
    });
  });

  it('dot-folders under changes and archive are ignored', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      const p = await s.load();
      await w(dir, 'openspec/changes/.hidden/proposal.md', '# hidden\n');
      await w(dir, 'openspec/changes/archive/.stash/proposal.md', '# hidden\n');
      expect(await s.applyChanges(['openspec/changes/.hidden/proposal.md', 'openspec/changes/archive/.stash/proposal.md'])).toBe(p);
      await expectFresh(s, dir, 'dot folders');
      expect(s.project!.changes.some((c) => c.id.startsWith('.'))).toBe(false);
    });
  });

  it('Windows backslash and ./ prefixed paths behave the same', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await w(dir, 'openspec/changes/update-docs/tasks.md', '## 1. D\n- [x] 1.1 Fix typo in getting started\n- [ ] 1.2 Add FAQ section [tier:standard]\n');
      await s.applyChanges(['openspec\\changes\\update-docs\\tasks.md']);
      await expectFresh(s, dir, 'backslash');
      expect(s.project!.recent[0]).toMatchObject({ kind: 'completed', changeId: 'update-docs' });
      await w(dir, 'openspec/changes/update-docs/tasks.md', '## 1. D\n- [x] 1.1 Fix typo in getting started\n- [x] 1.2 Add FAQ section [tier:standard]\n');
      await s.applyChanges(['.\\openspec\\changes\\update-docs\\tasks.md']);
      await expectFresh(s, dir, 'dot-backslash');
      expect(classifyPath('.\\.specsquad\\decisions.jsonl').kind).toBe('decisions');
      expect(classifyPath('openspec\\changes\\archive\\2026-01-01-x\\tasks.md')).toEqual({ kind: 'change', dir: 'openspec/changes/archive/2026-01-01-x', archived: true });
      expect(classifyPath('openspec/changes/archive/.x/a.md').kind).toBe('none');
      expect(classifyPath('openspec/changes/.x/a.md').kind).toBe('none');
      expect(classifyPath('openspec').kind).toBe('all');
      expect(classifyPath('openspec/changes/archive').kind).toBe('all');
    });
  });

  it('classifyPath: archive folder is not mistaken for a change called "archive"', () => {
    expect(classifyPath('openspec/changes/archive/tasks.md')).toMatchObject({ archived: true });
  });

  it('concurrent applyChanges calls end in a consistent state', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      const seen: (Project | undefined)[] = [];
      const calls: Promise<unknown>[] = [];
      for (let i = 0; i < 6; i++) {
        await w(dir, `openspec/changes/c${i}/proposal.md`, `# c${i}\n`);
        await w(dir, `openspec/changes/c${i}/tasks.md`, `## 1. T\n- [ ] 1.1 Task ${i}\n`);
        calls.push(s.applyChanges([`openspec/changes/c${i}/tasks.md`]).then((p) => seen.push(p)));
      }
      calls.push(s.applyChanges(['openspec\\changes\\update-docs']));
      calls.push(s.applyChanges(['.specsquad/decisions.jsonl']));
      calls.push(s.load());
      await Promise.all(calls);
      await expectFresh(s, dir, 'concurrent');
      expect(s.project!.changes.filter((c) => /^c\d$/.test(c.id))).toHaveLength(6);
    });
  });

  it('concurrent calls interleaved with file edits still converge', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      const f = 'openspec/changes/update-docs/tasks.md';
      const ps: Promise<unknown>[] = [];
      for (let i = 0; i < 5; i++) {
        const boxes = Array.from({ length: 2 }, (_, j) => `- [${(i + j) % 2 ? 'x' : ' '}] 1.${j + 1} Item number ${j}`).join('\n');
        await w(dir, f, `## 1. D\n${boxes}\n`);
        ps.push(s.applyChanges([f]));
      }
      await Promise.all(ps);
      await s.applyChanges([f]);
      await expectFresh(s, dir, 'converge');
    });
  });

  it('a broken policy on first load leaves no project but sets error; fixing it recovers', async () => {
    await withCopy(async (dir) => {
      await w(dir, '.specsquad/routing.yaml', 'version: 1\ndefault: nope\ntiers: {}\n');
      const s = new ProjectStore(dir);
      expect(await s.load()).toBeUndefined();
      expect(s.error?.message).toMatch(/policy is invalid/);
      await rm(path.join(dir, '.specsquad/routing.yaml'));
      await s.applyChanges(['.specsquad/routing.yaml']);
      expect(s.error).toBeUndefined();
      await expectFresh(s, dir, 'recovered');
    });
  });

  it('while the policy is broken, change edits are still absorbed and show after recovery', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await w(dir, '.specsquad/routing.yaml', 'version: 1\ndefault: nope\ntiers: {}\n');
      await s.applyChanges(['.specsquad/routing.yaml']);
      await w(dir, 'openspec/changes/idea-only/tasks.md', '## 1. x\n- [ ] 1.1 Something\n');
      await s.applyChanges(['openspec/changes/idea-only/tasks.md']);
      expect(s.error).toBeDefined();
      await rm(path.join(dir, '.specsquad/routing.yaml'));
      await s.applyChanges(['.specsquad/routing.yaml']);
      await expectFresh(s, dir, 'after recovery');
      expect(s.project!.changes.find((c) => c.id === 'idea-only')!.total).toBe(1);
    });
  });

  it('repo with no openspec folder: loads empty, then picks up a new openspec tree', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'specsquad-empty-'));
    try {
      const s = new ProjectStore(dir);
      const p = await s.load();
      expect(p!.changes).toEqual([]);
      expect(p!.warnings.map((x) => x.message)).toContain('no openspec/ folder found');
      await w(dir, 'openspec/changes/add-x/proposal.md', '# x\n');
      await w(dir, 'openspec/changes/add-x/tasks.md', '## 1. a\n- [ ] 1.1 do it\n');
      await s.applyChanges(['openspec/changes/add-x/proposal.md']);
      await expectFresh(s, dir, 'first change in empty repo');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('applyChanges before load() does a full load', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      const p = await s.applyChanges(['openspec/changes/add-auth/tasks.md']);
      expect(p).toBeDefined();
      await expectFresh(s, dir, 'cold apply');
    });
  });
});

describe('ProjectStore completed events', () => {
  const tick = (src: string, n: number) => src.replace(new RegExp(`- \\[ \\] ${n}\\.`), `- [x] ${n}.`);

  it('none on first load, even though add-auth 1.1 is already done', async () => {
    const s = new ProjectStore(FIXTURE);
    const p = await s.load();
    expect(p!.recent.filter((r) => r.kind === 'completed')).toEqual([]);
    await s.load();
    expect(s.project!.recent.filter((r) => r.kind === 'completed')).toEqual([]);
  });

  it('only newly ticked tasks emit; unrelated edits and re-applies do not', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      const f = 'openspec/changes/add-auth/tasks.md';
      const src = await readFile(path.join(dir, f), 'utf8');
      await w(dir, f, tick(src, 1) .replace('- [ ] 1.2', '- [x] 1.2'));
      await s.applyChanges([f]);
      let done = s.project!.recent.filter((r) => r.kind === 'completed');
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ changeId: 'add-auth', tier: 'heavy' });
      expect(done[0]!.title).toContain('add-auth#1.2');
      expect(done[0]!.taskKey).toBe(findTask(s.project!, 'add-auth#1.2')!.key);

      // same file applied again, and another change touched: no new events
      await s.applyChanges([f]);
      await w(dir, 'openspec/changes/idea-only/proposal.md', '# changed\n');
      await s.applyChanges([f, 'openspec/changes/idea-only/proposal.md']);
      done = s.project!.recent.filter((r) => r.kind === 'completed');
      expect(done).toHaveLength(1);

      // untick then tick again: emits again
      await w(dir, f, src);
      await s.applyChanges([f]);
      expect(s.project!.recent.filter((r) => r.kind === 'completed')).toHaveLength(1);
      await w(dir, f, src.replace('- [ ] 1.3', '- [x] 1.3'));
      await s.applyChanges([f]);
      expect(s.project!.recent.filter((r) => r.kind === 'completed')).toHaveLength(2);
    });
  });

  it('a full load() after events keeps the session feed but does not add events', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      const f = 'openspec/changes/update-docs/tasks.md';
      await w(dir, f, (await readFile(path.join(dir, f), 'utf8')).replace('- [ ] 1.1', '- [x] 1.1'));
      await s.applyChanges([f]);
      await s.load();
      expect(s.project!.recent.filter((r) => r.kind === 'completed')).toHaveLength(1);
    });
  });

  it('a task that is already done and whose change is archived does not emit', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      const a = 'openspec/changes/archive/2026-11-01-initial-setup';
      const b = 'openspec/changes/archive/2026-11-09-initial-setup';
      await rename(path.join(dir, a), path.join(dir, b));
      await s.applyChanges([a, b]);
      expect(s.project!.recent.filter((r) => r.kind === 'completed')).toEqual([]);
    });
  });

  it('is capped at 50 and keeps the newest', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      const mk = (done: number) => '## 1. Bulk\n' + Array.from({ length: 60 }, (_, i) => `- [${i < done ? 'x' : ' '}] 1.${i + 1} Bulk item ${i + 1}`).join('\n') + '\n';
      await w(dir, 'openspec/changes/bulk/proposal.md', '# bulk\n');
      await w(dir, 'openspec/changes/bulk/tasks.md', mk(0));
      await s.applyChanges(['openspec/changes/bulk/proposal.md']);
      await w(dir, 'openspec/changes/bulk/tasks.md', mk(60));
      await s.applyChanges(['openspec/changes/bulk/tasks.md']);
      let done = s.project!.recent.filter((r) => r.kind === 'completed');
      expect(done).toHaveLength(50);
      expect(s.project!.recent.length).toBeLessThanOrEqual(50);
      // second round: tick one more brand-new task; feed stays at 50
      await w(dir, 'openspec/changes/update-docs/tasks.md', '## 1. D\n- [x] 1.1 Fix typo in getting started\n- [ ] 1.2 Add FAQ section [tier:standard]\n');
      await s.applyChanges(['openspec/changes/update-docs/tasks.md']);
      done = s.project!.recent.filter((r) => r.kind === 'completed');
      expect(done).toHaveLength(50);
      expect(done[0]!.changeId).toBe('update-docs');
    });
  });

  it('editing the text of an already-done task is not a completion', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      const f = 'openspec/changes/add-auth/tasks.md';
      const src = await readFile(path.join(dir, f), 'utf8');
      await w(dir, f, src.replace('Add users table migration', 'Add users table migration v2'));
      await s.applyChanges([f]);
      expect(s.project!.recent.filter((r) => r.kind === 'completed')).toEqual([]);
    });
  });
});

describe('buildRecent', () => {
  it('orders newest first, merges archived + run + review, honours the limit', async () => {
    const p = await loadProject(FIXTURE);
    const t = findTask(p, 'refactor-core#1.1')!;
    const mkRun = (ts: string) => ({ ts, by: 'b', kind: 'run' as const, taskKey: t.key, changeId: 'refactor-core', tier: 'heavy' });
    const decisions = {
      ...p.decisions,
      records: [
        mkRun('2026-12-01T10:00:00Z'),
        { ts: '2026-12-03T10:00:00Z', by: 'b', kind: 'review' as const, changeId: 'add-auth', outcome: 'fail' as const },
        mkRun('2026-12-02T10:00:00Z'),
        { ts: '2026-12-04T00:00:00Z', by: 'b', kind: 'override' as const, taskKey: t.key, tier: 'light' },
      ],
    };
    const items = buildRecent(p.changes, decisions);
    expect(items.map((i) => i.kind)).toEqual(['review', 'run', 'run', 'archived']);
    expect(items.map((i) => i.ts)).toEqual(['2026-12-03T10:00:00Z', '2026-12-02T10:00:00Z', '2026-12-01T10:00:00Z', '2026-11-01']);
    expect(items[0]!.title).toBe('Review fail: add-auth');
    expect(items[1]!.title).toBe('refactor-core#1.1 Split `src/core/engine.ts` into modules');
    expect(buildRecent(p.changes, decisions, 2)).toHaveLength(2);
    expect(buildRecent(p.changes, decisions, 0)).toEqual([]);
    expect(buildRecent([], { ...decisions, records: [] })).toEqual([]);
  });

  it('run records with unknown task keys fall back to the key; run without changeId is skipped', async () => {
    const p = await loadProject(FIXTURE);
    const decisions = {
      ...p.decisions,
      records: [
        { ts: '2026-12-01T00:00:00Z', by: 'b', kind: 'run' as const, taskKey: 'gone#deadbeef', changeId: 'gone' },
        { ts: '2026-12-02T00:00:00Z', by: 'b', kind: 'run' as const, taskKey: 'x#1' },
        { ts: '2026-12-03T00:00:00Z', by: 'b', kind: 'run' as const, changeId: 'add-auth' },
        { ts: '2026-12-04T00:00:00Z', by: 'b', kind: 'review' as const, changeId: 'gone' },
      ],
    };
    const items = buildRecent(p.changes, decisions);
    expect(items.find((i) => i.taskKey === 'gone#deadbeef')).toMatchObject({ title: 'gone#deadbeef' });
    expect(items.find((i) => i.taskKey === 'gone#deadbeef')).not.toHaveProperty('tier');
    expect(items.filter((i) => i.kind === 'run')).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'review', title: 'Review pass: gone' });
  });

  it('archived change without a date prefix is not listed', async () => {
    await withCopy(async (dir) => {
      await rename(path.join(dir, 'openspec/changes/archive/2026-11-01-initial-setup'), path.join(dir, 'openspec/changes/archive/nodate'));
      const p = await loadProject(dir);
      expect(p.recent.filter((r) => r.kind === 'archived')).toEqual([]);
    });
  });

  it('end to end through loadProject: persisted runs are in recent, newest first', async () => {
    await withCopy(async (dir) => {
      await appendDecision(dir, { by: 'a', kind: 'review', changeId: 'add-auth', outcome: 'pass', ts: '2026-12-05T00:00:00Z' });
      await appendDecision(dir, { by: 'a', kind: 'review', changeId: 'add-auth', outcome: 'fail', ts: '2026-12-06T00:00:00Z' });
      const p = await loadProject(dir);
      expect(p.recent.map((r) => r.ts)).toEqual(['2026-12-06T00:00:00Z', '2026-12-05T00:00:00Z', '2026-11-01']);
    });
  });
});

describe('ProjectStore.applyFlush', () => {
  it('reloads everything when the batch asks for a full reload', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      // Add a change and name none of its paths: only a full reload can see it.
      await w(dir, 'openspec/changes/add-zzz/tasks.md', '## 1. A\n- [ ] 1.1 Something new\n');
      await s.applyFlush({ paths: [], full: true });
      expect(s.project!.changes.map((c) => c.id)).toContain('add-zzz');
      await expectFresh(s, dir, 'after a full flush');
    });
  });

  it('applies only the named paths when the batch is not full', async () => {
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      await w(dir, 'openspec/changes/add-yyy/tasks.md', '## 1. A\n- [ ] 1.1 Unseen\n');
      // The new folder is not named, so an incremental flush must not pick it up.
      await s.applyFlush({ paths: ['openspec/changes/add-auth/tasks.md'], full: false });
      expect(s.project!.changes.map((c) => c.id)).not.toContain('add-yyy');
    });
  });

  it('a drive-letter folder name stays inside the root', async () => {
    // `classifyPath` keeps the first segment after `openspec/changes/` whatever
    // it spells, so this reaches `reloadChange` as the folder name `C:`. It must
    // be joined onto the root, not resolved against it: measured, `path.resolve`
    // lets the drive letter win and would read `C:\openspec\changes`. Nothing
    // outside the root may be read, and the store must survive the attempt.
    expect(classifyPath('openspec/changes/C:/evil')).toEqual({ kind: 'change', dir: 'openspec/changes/C:', archived: false });
    await withCopy(async (dir) => {
      const s = new ProjectStore(dir);
      await s.load();
      const before = s.project!.changes.map((c) => c.id);
      await s.applyFlush({ paths: ['openspec/changes/C:/evil'], full: false });
      expect(s.error).toBeUndefined();
      expect(s.project!.changes.map((c) => c.id)).toEqual(before);
    });
  });
});
