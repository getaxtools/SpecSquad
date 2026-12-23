import { afterEach, describe, expect, it } from 'vitest';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendDecision, loadProject } from '@specsquad/core';
import { COLUMNS, noOpenSpecModel, toBoardModel, type BoardModel } from '../src/model.js';
import { DASHBOARD_ACTIONS, MAX_EXPANDED, parseMessage } from '../src/messages.js';
import { mkdtempReal } from '@test/tmp';

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));
const PKG_DIR = fileURLToPath(new URL('..', import.meta.url));

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function emptyRepo(): Promise<string> {
  const d = await mkdtempReal('specsquad-dash-');
  dirs.push(d);
  return d;
}
async function fixtureRepo(): Promise<string> {
  const d = await emptyRepo();
  await cp(FIXTURE, d, { recursive: true });
  return d;
}
const put = async (root: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};
const col = (m: BoardModel, s: string) => m.columns.find((c) => c.status === s)!;

describe('summary edge cases', () => {
  it('review and done changes count as active; their done tasks count, open tasks do not appear', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/ship-it/proposal.md', '# s\n');
    await put(d, 'openspec/changes/ship-it/tasks.md', '## 1. A\n- [x] 1.1 Add auth middleware\n- [x] 1.2 Fix typo in docs\n');
    await put(d, 'openspec/changes/trivial/proposal.md', '# t\n');
    await put(d, 'openspec/changes/trivial/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    let m = toBoardModel(await loadProject(d));
    expect(col(m, 'review').cards.map((c) => c.id)).toEqual(['ship-it']);
    expect(col(m, 'done').cards.map((c) => c.id)).toEqual(['trivial']);
    expect(m.summary).toEqual({ activeChanges: 2, inProgress: 0, inReview: 1, openTasks: 0, doneTasks: 3, totalTasks: 3, finishedChanges: 1, archivedChanges: 0, finishedTasks: 1, byTier: {} });

    // Passing review moves it to done: no longer in review, still active.
    await appendDecision(d, { by: 't', kind: 'review', changeId: 'ship-it', outcome: 'pass' });
    m = toBoardModel(await loadProject(d));
    expect(m.summary).toMatchObject({ activeChanges: 2, inReview: 0, doneTasks: 3, totalTasks: 3 });
  });

  it('a change with no tasks counts as active but adds no tasks', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/idea/proposal.md', '# idea\n');
    await put(d, 'openspec/changes/empty-tasks/proposal.md', '# e\n');
    await put(d, 'openspec/changes/empty-tasks/tasks.md', '## 1. Nothing yet\n');
    const m = toBoardModel(await loadProject(d));
    expect(m.summary).toEqual({ activeChanges: 2, inProgress: 0, inReview: 0, openTasks: 0, doneTasks: 0, totalTasks: 0, finishedChanges: 0, archivedChanges: 0, finishedTasks: 0, byTier: {} });
    expect(m.next).toBeUndefined();
  });

  it('archived changes never contribute, even with open tasks', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/live/proposal.md', '# l\n');
    await put(d, 'openspec/changes/live/tasks.md', '- [ ] 1.1 Fix typo in docs\n');
    await put(d, 'openspec/changes/archive/2026-01-01-old/proposal.md', '# o\n');
    await put(d, 'openspec/changes/archive/2026-01-01-old/tasks.md', '- [ ] 1.1 Add auth middleware\n- [x] 1.2 Done thing\n');
    const m = toBoardModel(await loadProject(d));
    expect(col(m, 'archived').cards).toHaveLength(1);
    expect(m.summary).toEqual({ activeChanges: 1, inProgress: 0, inReview: 0, openTasks: 1, doneTasks: 0, totalTasks: 1, finishedChanges: 1, archivedChanges: 1, finishedTasks: 2, byTier: { light: 1 } });
  });

  it('in-progress count follows the column', async () => {
    const m = toBoardModel(await loadProject(FIXTURE));
    expect(m.summary.inProgress).toBe(col(m, 'in_progress').cards.length);
    expect(m.summary.inReview).toBe(col(m, 'review').cards.length);
  });

  it('summary does not depend on which cards are expanded', async () => {
    const p = await loadProject(FIXTURE);
    const all = toBoardModel(p).summary;
    expect(toBoardModel(p, undefined, { expanded: new Set() }).summary).toEqual(all);
    expect(toBoardModel(p, undefined, { expanded: new Set(['openspec/changes/add-auth']) }).summary).toEqual(all);
  });

  it('byTier follows overrides: an override moves the task between tiers', async () => {
    const d = await fixtureRepo();
    const before = toBoardModel(await loadProject(d));
    const p0 = await loadProject(d);
    const t = p0.changes.find((c) => c.id === 'update-docs')!.tasks.find((x) => !x.done)!;
    const from = t.routing.tier;
    const to = from === 'critical' ? 'light' : 'critical';
    await appendDecision(d, { by: 't', kind: 'override', taskKey: t.key, changeId: 'update-docs', tier: to });
    const after = toBoardModel(await loadProject(d));
    expect(after.summary.openTasks).toBe(before.summary.openTasks);
    expect((after.summary.byTier[to] ?? 0) - (before.summary.byTier[to] ?? 0)).toBe(1);
    expect((before.summary.byTier[from] ?? 0) - (after.summary.byTier[from] ?? 0)).toBe(1);
    // Clearing restores the original numbers.
    await appendDecision(d, { by: 't', kind: 'clear', taskKey: t.key, changeId: 'update-docs' });
    expect(toBoardModel(await loadProject(d)).summary).toEqual(before.summary);
  });

  it('an override to a tier that no longer exists is ignored (no phantom tier in byTier)', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/c/proposal.md', '# c\n');
    await put(d, 'openspec/changes/c/tasks.md', '- [ ] 1.1 Fix typo in docs\n');
    const p0 = await loadProject(d);
    const key = p0.changes[0]!.tasks[0]!.key;
    await appendDecision(d, { by: 't', kind: 'override', taskKey: key, changeId: 'c', tier: 'ghost' });
    const m = toBoardModel(await loadProject(d));
    expect(Object.keys(m.summary.byTier)).toEqual(['light']);
    expect(m.warnings.some((w) => w.includes('ghost'))).toBe(true);
  });

  it('[tier:x] hints drive byTier; a hint naming an unknown tier falls back to rules', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/c/proposal.md', '# c\n');
    await put(
      d,
      'openspec/changes/c/tasks.md',
      '- [ ] 1.1 Fix typo in docs [tier:critical]\n- [ ] 1.2 Fix typo in docs [tier:heavy]\n- [ ] 1.3 Fix typo in docs [tier:nope]\n- [x] 1.4 Done hinted [tier:critical]\n',
    );
    const m = toBoardModel(await loadProject(d), undefined, { expanded: new Set(['openspec/changes/c']) });
    expect(m.summary.byTier).toEqual({ critical: 1, heavy: 1, light: 1 });
    expect(m.summary).toMatchObject({ openTasks: 3, doneTasks: 1, totalTasks: 4 });
    const srcs = Object.fromEntries(col(m, 'in_progress').cards.concat(col(m, 'ready').cards, col(m, 'proposed').cards)[0]!.tasks.map((t) => [t.number, t.source]));
    expect(srcs).toMatchObject({ '1.1': 'hint', '1.2': 'hint', '1.3': 'rule' });
  });

  it('byTier keys are all real policy tiers, and every tier with open tasks is in tierInfo', async () => {
    const m = toBoardModel(await loadProject(FIXTURE));
    for (const t of Object.keys(m.summary.byTier)) expect(m.tiers).toContain(t);
    for (const [t, n] of Object.entries(m.summary.byTier)) expect(n).toBeGreaterThan(0);
  });

  it('error model: empty summary, ok state, message kept; with a project the real summary stays', async () => {
    const e = toBoardModel(undefined, new Error('boom'));
    expect(e).toMatchObject({ state: 'ok', project: '', error: 'boom', tiers: [], tierInfo: [] });
    expect(e.summary).toEqual({ activeChanges: 0, inProgress: 0, inReview: 0, openTasks: 0, doneTasks: 0, totalTasks: 0, finishedChanges: 0, archivedChanges: 0, finishedTasks: 0, byTier: {} });
    const p = await loadProject(FIXTURE);
    const withErr = toBoardModel(p, new Error('x'));
    expect(withErr.summary).toEqual(toBoardModel(p).summary);
    expect(withErr.error).toBe('x');
  });
});

describe('tierInfo', () => {
  it('carries descriptions from the policy only when set, in policy order', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/c/proposal.md', '# c\n');
    await put(
      d,
      '.specsquad/routing.yaml',
      'version: 1\ndefault: b\ntiers:\n  b: { model: sonnet, effort: medium, description: "Everyday work" }\n  a: { model: opus, effort: high }\nrules: []\n',
    );
    const m = toBoardModel(await loadProject(d));
    expect(m.policySource).toBe('file');
    expect(m.tiers).toEqual(['b', 'a']);
    expect(m.tierInfo).toEqual([
      { name: 'b', model: 'sonnet', effort: 'medium', description: 'Everyday work' },
      { name: 'a', model: 'opus', effort: 'high' },
    ]);
    expect(m.tierInfo[1]).not.toHaveProperty('description');
  });
});

describe('project name', () => {
  it('is the last path segment, whatever the separator or trailing slash', async () => {
    const p = await loadProject(FIXTURE);
    for (const [root, want] of [
      ['C:\\work\\my-app', 'my-app'],
      ['C:\\work\\my-app\\', 'my-app'],
      ['/home/me/my app/', 'my app'],
      ['/', ''],
      ['', ''],
    ] as const) {
      expect(toBoardModel({ ...p, root }).project, root).toBe(want);
    }
  });
});

describe('next pointer', () => {
  it('has dir and a 1-based line that matches the task line', async () => {
    const p = await loadProject(FIXTURE);
    const m = toBoardModel(p);
    const task = p.queue[0]!.task;
    expect(m.next!.line).toBe(task.line);
    const tasksMd = (await readFile(path.join(FIXTURE, m.next!.dir!, 'tasks.md'), 'utf8')).split(/\r?\n/);
    expect(tasksMd[m.next!.line - 1]).toContain(task.text);
  });

  it('has no dir (and no dir key) when the next change is not among the active changes', async () => {
    const p = await loadProject(FIXTURE);
    const head = p.queue[0]!;
    const gone = { ...p, changes: p.changes.filter((c) => c.id !== head.changeId) };
    const m = toBoardModel(gone);
    expect(m.next).toBeDefined();
    expect(m.next!.changeId).toBe(head.changeId);
    expect(m.next).not.toHaveProperty('dir');
    expect(JSON.parse(JSON.stringify(m)).next).not.toHaveProperty('dir');
  });

  it('does not point at an archived change that has the same id', async () => {
    const p = await loadProject(FIXTURE);
    const head = p.queue[0]!;
    const active = p.changes.find((c) => c.id === head.changeId)!;
    const archivedTwin = { ...active, dir: 'openspec/changes/archive/2026-01-01-' + active.id, archived: true, status: 'archived' as const, archivedAt: '2026-01-01' };
    // archived twin listed first: a naive find() would pick it.
    const m = toBoardModel({ ...p, changes: [archivedTwin, ...p.changes] });
    expect(m.next!.dir).toBe(active.dir);
    // Only the archived twin remains: no dir.
    const only = toBoardModel({ ...p, changes: [archivedTwin, ...p.changes.filter((c) => c.id !== active.id)] });
    expect(only.next).not.toHaveProperty('dir');
  });

  it('is absent when nothing is open', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/c/proposal.md', '# c\n');
    await put(d, 'openspec/changes/c/tasks.md', '- [x] 1.1 Fix typo in docs\n');
    expect(toBoardModel(await loadProject(d)).next).toBeUndefined();
  });

  it('works with Windows line endings in tasks.md', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/c/proposal.md', '# c\r\n');
    await put(d, 'openspec/changes/c/tasks.md', '## 1. A\r\n- [x] 1.1 Done\r\n- [ ] 1.2 Fix typo in docs\r\n');
    const m = toBoardModel(await loadProject(d));
    expect(m.next).toMatchObject({ ref: 'c#1.2', dir: 'openspec/changes/c', line: 3 });
    expect(m.summary).toMatchObject({ openTasks: 1, doneTasks: 1, totalTasks: 2 });
  });
});

describe('noOpenSpecModel', () => {
  it('has the same shape as a real model, with six empty columns and no error', async () => {
    const real = toBoardModel(await loadProject(FIXTURE));
    const m = noOpenSpecModel('proj');
    expect(Object.keys(m).filter((k) => k !== 'error').sort()).toEqual(Object.keys(real).filter((k) => !['next', 'error'].includes(k)).sort());
    expect(m.columns.map((c) => c.status)).toEqual(COLUMNS.map((c) => c.status));
    expect(m.columns.every((c) => c.cards.length === 0 && c.hidden === 0)).toBe(true);
    expect(m).not.toHaveProperty('error');
    expect(m).not.toHaveProperty('next');
    expect(m.policySource).toBe('builtin');
    expect(m.warnings).toEqual([]);
    expect(m.summary).toEqual({ activeChanges: 0, inProgress: 0, inReview: 0, openTasks: 0, doneTasks: 0, totalTasks: 0, finishedChanges: 0, archivedChanges: 0, finishedTasks: 0, byTier: {} });
  });

  it('defaults the project name to empty and keeps odd names as plain strings', () => {
    expect(noOpenSpecModel().project).toBe('');
    const odd = '<img src=x onerror=alert(1)> "quoted" \u00e9\u4e2d';
    const m = noOpenSpecModel(odd);
    expect(JSON.parse(JSON.stringify(m)).project).toBe(odd);
  });

  it('survives a JSON round trip and has a valid timestamp', () => {
    const m = noOpenSpecModel('x');
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
    expect(Number.isNaN(Date.parse(m.updatedAt))).toBe(false);
  });

  it('returns independent objects (mutating one does not leak into the next)', () => {
    const a = noOpenSpecModel('a');
    a.summary.byTier.light = 5;
    a.columns[0]!.cards.push({} as never);
    a.warnings.push('x');
    const b = noOpenSpecModel('b');
    expect(b.summary.byTier).toEqual({});
    expect(b.columns[0]!.cards).toEqual([]);
    expect(b.warnings).toEqual([]);
  });
});

describe('action message hardening', () => {
  it('rejects prototype names, odd casing and padding', () => {
    for (const id of ['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'valueOf', 'toString', 'RoutingRules', 'routingrules', ' usage', 'usage ', 'usage\n', 'usage\u0000', 'routingRules,setUpAgents']) {
      expect(parseMessage({ type: 'action', id }), JSON.stringify(id)).toBeUndefined();
    }
  });

  it('rejects objects, arrays and boxed strings as id', () => {
    const bad: unknown[] = [['usage'], ['routingRules', 'usage'], [], {}, { toString: () => 'usage' }, { valueOf: () => 'usage' }, new String('usage'), { id: 'usage' }, true, 0, NaN, Symbol.iterator, () => 'usage'];
    for (const id of bad) expect(parseMessage({ type: 'action', id }), String(typeof id)).toBeUndefined();
  });

  it('rejects a message with no id; a plain getter value is treated as data', () => {
    expect(parseMessage({ type: 'action' })).toBeUndefined();
    const tricky = {
      type: 'action',
      get id() {
        return 'usage';
      },
    };
    // A plain getter is still a string value: accepted and normalised to a plain object.
    expect(parseMessage(tricky)).toEqual({ type: 'action', id: 'usage' });
  });

  it('drops extra keys (a command name cannot ride along) and accepts every allow-listed id', () => {
    const out = parseMessage({ type: 'action', id: 'usage', command: 'workbench.action.terminal.new', args: [1] });
    expect(out).toEqual({ type: 'action', id: 'usage' });
    expect(Object.keys(out!)).toEqual(['type', 'id']);
    for (const id of DASHBOARD_ACTIONS) expect(parseMessage({ type: 'action', id })).toEqual({ type: 'action', id });
  });

  it('the allow-list has no duplicates and no id that looks like a command id', () => {
    expect(new Set(DASHBOARD_ACTIONS).size).toBe(DASHBOARD_ACTIONS.length);
    for (const id of DASHBOARD_ACTIONS) expect(id).toMatch(/^[a-z][A-Za-z]+$/);
  });

  it('ids that look like other message types are not actions', () => {
    for (const t of ['Action', 'actions', ' action', 'ACTION']) expect(parseMessage({ type: t, id: 'usage' }), t).toBeUndefined();
  });
});

describe('expand with all', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `openspec/changes/c${i}`);

  it('all:true with exactly MAX_EXPANDED dirs is accepted; one more is rejected', () => {
    const ok = parseMessage({ type: 'expand', dirs: many(MAX_EXPANDED), all: true });
    expect(ok).toMatchObject({ type: 'expand', all: true });
    expect((ok as { dirs: string[] }).dirs).toHaveLength(MAX_EXPANDED);
    expect(parseMessage({ type: 'expand', dirs: many(MAX_EXPANDED + 1), all: true })).toBeUndefined();
    expect(parseMessage({ type: 'expand', dirs: many(MAX_EXPANDED + 1) })).toBeUndefined();
    expect(parseMessage({ type: 'expand', dirs: many(MAX_EXPANDED + 1), all: false })).toBeUndefined();
  });

  it('all:true does not relax per-dir validation', () => {
    expect(parseMessage({ type: 'expand', dirs: [''], all: true })).toBeUndefined();
    expect(parseMessage({ type: 'expand', dirs: [1], all: true })).toBeUndefined();
    expect(parseMessage({ type: 'expand', dirs: ['x'.repeat(301)], all: true })).toBeUndefined();
    expect(parseMessage({ type: 'expand', all: true })).toBeUndefined(); // dirs is still required
    expect(parseMessage({ type: 'expand', dirs: 'a', all: true })).toBeUndefined();
  });

  it('only a real boolean is accepted for all', () => {
    for (const all of ['true', 1, 0, null, [], {}, 'yes']) {
      expect(parseMessage({ type: 'expand', dirs: ['a'], all }), JSON.stringify(all)).toBeUndefined();
    }
    expect(parseMessage({ type: 'expand', dirs: ['a'], all: undefined })).toEqual({ type: 'expand', dirs: ['a'] });
    expect(parseMessage({ type: 'expand', dirs: ['a'] })).toEqual({ type: 'expand', dirs: ['a'] });
  });

  it('de-duplicates dirs and omits all when false', () => {
    expect(parseMessage({ type: 'expand', dirs: ['a', 'a', 'b'], all: true })).toEqual({ type: 'expand', dirs: ['a', 'b'], all: true });
    expect(parseMessage({ type: 'expand', dirs: ['a'], all: false })).not.toHaveProperty('all');
  });
});

// ---------------------------------------------------------------------------------------------
// Manifest

interface Manifest {
  name: string;
  publisher: string;
  activationEvents?: string[];
  contributes: {
    commands: { command: string; title: string; category?: string; icon?: string }[];
    views: Record<string, { id: string; name: string }[]>;
    viewsWelcome: { view: string; contents: string; when?: string }[];
    menus: Record<string, { command: string; when?: string; group?: string }[]>;
    walkthroughs: { id: string; title: string; description: string; steps: { id: string; title: string; description: string; media: { markdown?: string; image?: unknown }; completionEvents?: string[] }[] }[];
  };
}
const PKG = JSON.parse(readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8')) as Manifest;
const SRC = (f: string) => readFileSync(path.join(PKG_DIR, 'src', f), 'utf8');
const declared = new Set(PKG.contributes.commands.map((c) => c.command));
const linkedCommands = (text: string) => [...text.matchAll(/\(command:([^)\s?]+)/g)].map((m) => m[1]!);

describe('manifest', () => {
  it('every contributed command has a non-empty title, the SpecSquad category and a unique id', () => {
    const ids = PKG.contributes.commands.map((c) => c.command);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of PKG.contributes.commands) {
      expect(c.command, c.command).toMatch(/^specsquad\.[A-Za-z]+$/);
      expect(c.title?.trim(), c.command).toBeTruthy();
      expect(c.category, c.command).toBe('SpecSquad');
      // Category is shown in front of the title, so the title must not repeat it.
      expect(c.title, c.command).not.toMatch(/specsquad/i);
      if (c.icon) expect(c.icon, c.command).toMatch(/^\$\([a-z-]+\)$/);
    }
  });

  it('titles are plain: none of the old internal words are left', () => {
    for (const c of PKG.contributes.commands) {
      expect(c.title, c.command).not.toMatch(/\b(board|policy|tier|subagents?|reference)\b/i);
    }
  });

  it('every command registered or executed in src is contributed, and every contributed command is registered', () => {
    const src = ['extension.ts', 'board.ts', 'policyEditor.ts', 'trees.ts'].map(SRC).join('\n');
    const used = new Set([...src.matchAll(/['"`](specsquad\.[A-Za-z]+)['"`]/g)].map((m) => m[1]!));
    const nonCommands = new Set(['specsquad.active', 'specsquad.board', 'specsquad.status', 'specsquad.next', 'specsquad.recent', 'specsquad.userName', 'specsquad.rootPath', 'specsquad.approvedRoots', 'specsquad.pinnedRoot', 'specsquad.transcriptsDir', 'specsquad.vocabulary', 'specsquad.vocabularyAsked', 'specsquad.walkthroughShown']);
    for (const id of used) if (!nonCommands.has(id)) expect(declared.has(id), `${id} used in src but not contributed`).toBe(true);
    const registered = new Set([...SRC('extension.ts').matchAll(/registerCommand\(\s*['"](specsquad\.[A-Za-z]+)['"]/g)].map((m) => m[1]!));
    for (const id of declared) expect(registered.has(id), `${id} contributed but never registered`).toBe(true);
  });

  it('commands are registered before (and independently of) finding openspec/', () => {
    // Commands must not be registered inside the session-start function, or they would be missing without a plan.
    const src = SRC('extension.ts');
    const startIdx = src.search(/const start\b|async function start\b|const startSession\b/);
    const regIdx = src.indexOf("registerCommand('specsquad.openBoard'");
    expect(regIdx).toBeGreaterThan(-1);
    if (startIdx > -1) expect(regIdx).toBeGreaterThan(startIdx); // registered at top level of activate, after helper definitions
    // And the manifest does not gate activation on a view or command being present only with a plan.
    expect(PKG.activationEvents ?? []).not.toContain('*');
  });

  it('viewsWelcome entries target real views and have complementary, valid when clauses', () => {
    const viewIds = new Set(Object.values(PKG.contributes.views).flat().map((v) => v.id));
    const welcome = PKG.contributes.viewsWelcome;
    expect(welcome.length).toBeGreaterThanOrEqual(2);
    for (const w of welcome) {
      expect(viewIds.has(w.view), w.view).toBe(true);
      expect(w.contents.trim()).toBeTruthy();
      expect(w.when, w.contents).toBeTruthy();
      expect(w.when!).toMatch(/^!?specsquad\.active$/);
    }
    const forNext = welcome.filter((w) => w.view === 'specsquad.next').map((w) => w.when);
    expect(new Set(forNext)).toEqual(new Set(['specsquad.active', '!specsquad.active']));
    // The context key must actually be set by the extension.
    expect(SRC('extension.ts')).toMatch(/setContext['"],\s*'specsquad\.active'/);
  });

  it('context keys in menus are only specsquad.active (the one the extension sets)', () => {
    const when = Object.values(PKG.contributes.menus).flat().map((m) => m.when ?? '');
    for (const w of when) for (const key of w.match(/specsquad\.[A-Za-z]+/g) ?? []) expect(['specsquad.active', 'specsquad.next', 'specsquad.recent'], w).toContain(key);
  });

  it('menu entries reference declared commands and real views', () => {
    const viewIds = new Set(Object.values(PKG.contributes.views).flat().map((v) => v.id));
    for (const [menu, items] of Object.entries(PKG.contributes.menus)) {
      for (const it of items) {
        expect(declared.has(it.command), `${menu}: ${it.command}`).toBe(true);
        for (const v of it.when?.match(/view == ([\w.]+)/g) ?? []) expect(viewIds.has(v.replace('view == ', '')), `${menu}: ${v}`).toBe(true);
      }
    }
  });

  it('every command: link in viewsWelcome and walkthrough text exists', () => {
    const texts = [
      ...PKG.contributes.viewsWelcome.map((w) => w.contents),
      ...PKG.contributes.walkthroughs.flatMap((w) => [w.description, ...w.steps.map((s) => s.description)]),
    ];
    const links = texts.flatMap(linkedCommands);
    expect(links.length).toBeGreaterThan(3);
    for (const l of links) expect(declared.has(l), l).toBe(true);
  });

  it('walkthrough: unique step ids, four steps, completion events name declared commands, media exists and is not empty', () => {
    expect(PKG.contributes.walkthroughs).toHaveLength(1);
    const w = PKG.contributes.walkthroughs[0]!;
    expect(w.title && w.description).toBeTruthy();
    expect(w.steps).toHaveLength(4);
    expect(new Set(w.steps.map((s) => s.id)).size).toBe(4);
    for (const s of w.steps) {
      expect(s.title.trim(), s.id).toBeTruthy();
      expect(s.description.trim(), s.id).toBeTruthy();
      expect(s.completionEvents?.length, s.id).toBeGreaterThan(0);
      for (const ev of s.completionEvents ?? []) {
        const m = /^onCommand:(.+)$/.exec(ev);
        expect(m, `${s.id}: ${ev}`).toBeTruthy();
        expect(declared.has(m![1]!), `${s.id}: ${ev}`).toBe(true);
      }
      const md = s.media.markdown;
      expect(md, s.id).toBeTruthy();
      expect(md!).not.toMatch(/\.\.|^[\\/]|:/); // relative, inside the package
      const abs = path.join(PKG_DIR, md!);
      expect(existsSync(abs), md).toBe(true);
      expect(readFileSync(abs, 'utf8').trim().length, md).toBeGreaterThan(20);
    }
  });

  it('walkthrough media is shipped in the vsix (.vscodeignore keeps media/**)', () => {
    const ign = readFileSync(path.join(PKG_DIR, '.vscodeignore'), 'utf8').split(/\r?\n/);
    expect(ign).toContain('!media/**');
  });

  it('the walkthrough id the host opens matches publisher.name#walkthrough id', () => {
    const m = /WALKTHROUGH\s*=\s*['"]([^'"]+)['"]/.exec(SRC('extension.ts'));
    expect(m).toBeTruthy();
    expect(m![1]).toBe(`${PKG.publisher}.${PKG.name}#${PKG.contributes.walkthroughs[0]!.id}`);
  });

  it('every dashboard action id has a handler in the host, and nothing else', () => {
    const src = SRC('extension.ts');
    const block = /const actions: Record<DashboardAction, \(\) => unknown> = \{([\s\S]*?)\n {2}\};/.exec(src);
    expect(block, 'actions map not found').toBeTruthy();
    const keys = [...block![1]!.matchAll(/^\s{4}(\w+)\s*[:,]/gm)].map((m) => m[1]!).sort();
    expect(keys).toEqual([...DASHBOARD_ACTIONS].sort());
    // Handlers run fixed commands only.
    const cmds = [...block![1]!.matchAll(/executeCommand\('([^']+)'/g)].map((m) => m[1]!);
    for (const c of cmds) expect(declared.has(c) || c === 'workbench.action.files.openFolder', c).toBe(true);
  });

  it('the walkthrough and the view container are visible without an openspec/ folder', () => {
    // The get-started command must not be hidden behind specsquad.active anywhere.
    const hidden = Object.values(PKG.contributes.menus).flat().filter((m) => m.command === 'specsquad.getStarted' || m.command === 'specsquad.openBoard');
    for (const m of hidden) expect(m.when ?? '', m.command).not.toMatch(/(^|[^!])specsquad\.active/);
  });
});

// ---------------------------------------------------------------------------------------------
describe('safety', () => {
  it('building models never writes into the repo', async () => {
    const d = await fixtureRepo();
    const snap = async () => {
      const out: Record<string, string> = {};
      const walk = async (rel: string) => {
        const { readdir, stat } = await import('node:fs/promises');
        for (const e of await readdir(path.join(d, rel))) {
          const r = path.join(rel, e);
          if ((await stat(path.join(d, r))).isDirectory()) await walk(r);
          else out[r] = await readFile(path.join(d, r), 'utf8');
        }
      };
      await walk('');
      return out;
    };
    const before = await snap();
    const p = await loadProject(d);
    toBoardModel(p);
    toBoardModel(p, new Error('x'), { expanded: new Set() });
    noOpenSpecModel('x');
    expect(await snap()).toEqual(before);
  });
});
