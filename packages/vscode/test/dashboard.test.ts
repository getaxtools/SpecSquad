import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { cleanName, loadProject } from '@specsquad/core';
import { noOpenSpecModel, toBoardModel } from '../src/model.js';
import { DASHBOARD_ACTIONS, parseMessage } from '../src/messages.js';
import { mkdtempReal } from '@test/tmp';

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));
const PKG = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
  contributes: { commands: { command: string; title: string }[]; walkthroughs: { id: string; steps: { media: { markdown?: string } }[] }[] };
};

describe('dashboard model', () => {
  it('adds the project name, tier info and summary totals', async () => {
    const m = toBoardModel(await loadProject(FIXTURE));
    expect(m.state).toBe('ok');
    expect(m.project).toBe('basic');
    expect(m.tierInfo.map((t) => t.name)).toEqual(m.tiers);
    expect(m.tierInfo[0]).toMatchObject({ name: 'light', model: 'haiku', effort: 'low' });

    const active = m.columns.filter((c) => c.status !== 'archived').flatMap((c) => c.cards);
    const s = m.summary;
    expect(s.activeChanges).toBe(active.length);
    expect(s.inProgress).toBe(1);
    expect(s.inReview).toBe(0);
    expect(s.totalTasks).toBe(active.reduce((n, c) => n + c.total, 0));
    expect(s.doneTasks).toBe(active.reduce((n, c) => n + c.done, 0));
    expect(Object.values(s.byTier).reduce((a, b) => a + b, 0)).toBe(s.openTasks);
    expect(s.openTasks).toBe(s.totalTasks - s.doneTasks);
  });

  it('leaves archived changes out of every in-flight number, and counts them only as finished', async () => {
    const p = await loadProject(FIXTURE);
    const before = toBoardModel(p).summary;
    p.changes = p.changes.filter((c) => !c.archived);
    const after = toBoardModel(p).summary;
    // Archived work contributes to nothing that answers "what is being worked
    // on": dropping it leaves every in-flight number untouched.
    const inFlight = ({ finishedChanges, archivedChanges, finishedTasks, ...rest }: typeof before) => rest;
    expect(inFlight(after)).toEqual(inFlight(before));
    // It is counted as finished, though, which is the whole point: it used to
    // be left out of every number on the dashboard.
    expect(before).toMatchObject({ finishedChanges: 1, archivedChanges: 1, finishedTasks: 2 });
    expect(after).toMatchObject({ finishedChanges: 0, archivedChanges: 0, finishedTasks: 0 });
  });

  it('points the next task at its change folder and tasks.md line', async () => {
    const m = toBoardModel(await loadProject(FIXTURE));
    expect(m.next).toMatchObject({ ref: 'add-auth#1.2', changeId: 'add-auth', dir: 'openspec/changes/add-auth' });
    expect(m.next!.line).toBeGreaterThan(0);
  });

  it('has a getting-started model for folders without openspec/', () => {
    const m = noOpenSpecModel('my-app');
    expect(m).toMatchObject({ state: 'no-openspec', project: 'my-app', tiers: [], tierInfo: [] });
    expect(m.summary.openTasks).toBe(0);
    expect(m.columns.every((c) => c.cards.length === 0)).toBe(true);
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
  });

  it('empty model when the project failed to load keeps state ok and shows the error', () => {
    const m = toBoardModel(undefined, new Error('bad rules'));
    expect(m).toMatchObject({ state: 'ok', error: 'bad rules', summary: { activeChanges: 0 } });
  });
});

describe('task limits and names', () => {
  it('stops sending tasks past maxTasks and says so', async () => {
    const p = await loadProject(FIXTURE);
    const all = toBoardModel(p);
    expect(all.truncated).toBeUndefined();
    const m = toBoardModel(p, undefined, { maxTasks: 3 });
    expect(m.truncated).toBe(true);
    const loaded = m.columns.flatMap((c) => c.cards).filter((c) => c.tasksLoaded);
    expect(loaded.reduce((n, c) => n + c.tasks.length, 0)).toBeLessThanOrEqual(3);
    expect(m.summary).toEqual(all.summary); // totals never depend on what was sent
  });

  it('cleanName removes invisible and direction characters and counts code points', () => {
    const rlo = String.fromCodePoint(0x202e);
    const zw = String.fromCodePoint(0x200b);
    const bom = String.fromCodePoint(0xfeff);
    expect(cleanName(`al${rlo}ice${zw}${bom}`)).toBe('alice');
    const emoji = String.fromCodePoint(0x1f600);
    const cut = cleanName(emoji.repeat(150));
    expect([...cut].length).toBe(100);
    expect(cut).toBe(emoji.repeat(100)); // no half surrogate pair at the end
  });

  it('override author shown on the dashboard is cleaned', async () => {
    const { mkdtemp, cp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const { appendDecision, findTask } = await import('@specsquad/core');
    const dir = await mkdtempReal('sq-dash-');
    try {
      await cp(FIXTURE, dir, { recursive: true });
      const t = findTask(await loadProject(dir), 'add-auth#1.2')!;
      await appendDecision(dir, { by: `mallory${String.fromCodePoint(0x202e)}eciла`, kind: 'override', taskKey: t.key, changeId: 'add-auth', tier: 'light' });
      const m = toBoardModel(await loadProject(dir));
      const task = m.columns.flatMap((c) => c.cards).flatMap((c) => c.tasks).find((x) => x.key === t.key)!;
      expect(task.overriddenBy).toBe('malloryeciла');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('dashboard messages', () => {
  it('expand only keeps finished together with all', () => {
    expect(parseMessage({ type: 'expand', dirs: [], all: true, finished: true })).toEqual({ type: 'expand', dirs: [], all: true, finished: true });
    expect(parseMessage({ type: 'expand', dirs: [], finished: true })).toEqual({ type: 'expand', dirs: [] });
    expect(parseMessage({ type: 'expand', dirs: [], all: true, finished: 1 })).toBeUndefined();
  });

  it('accepts only allow-listed actions', () => {
    for (const id of DASHBOARD_ACTIONS) expect(parseMessage({ type: 'action', id })).toEqual({ type: 'action', id });
    for (const id of ['workbench.action.terminal.new', 'specsquad.openBoard', '', 'constructor', 'toString', 42, null, undefined]) {
      expect(parseMessage({ type: 'action', id }), String(id)).toBeUndefined();
    }
  });

  it('expand can ask for every task', () => {
    expect(parseMessage({ type: 'expand', dirs: [], all: true })).toEqual({ type: 'expand', dirs: [], all: true });
    expect(parseMessage({ type: 'expand', dirs: ['a'], all: false })).toEqual({ type: 'expand', dirs: ['a'] });
    expect(parseMessage({ type: 'expand', dirs: [], all: 'yes' })).toBeUndefined();
  });
});

describe('manifest', () => {
  it('uses the plain command titles', () => {
    const titles = Object.fromEntries(PKG.contributes.commands.map((c) => [c.command, c.title]));
    expect(titles).toMatchObject({
      'specsquad.openBoard': 'Dashboard',
      'specsquad.copyNext': 'Copy Next Task',
      'specsquad.openPolicy': 'Routing Rules',
      'specsquad.showDryRun': 'Preview Rule Changes',
      'specsquad.generateAgents': 'Set Up Agents',
      'specsquad.showReport': 'Usage and Cost',
      'specsquad.refresh': 'Refresh',
      'specsquad.getStarted': 'Get Started',
    });
  });

  it('walkthrough media files exist', () => {
    const steps = PKG.contributes.walkthroughs.flatMap((w) => w.steps);
    expect(steps.length).toBe(4);
    for (const s of steps) expect(() => readFileSync(fileURLToPath(new URL(`../${s.media.markdown}`, import.meta.url)))).not.toThrow();
  });
});
