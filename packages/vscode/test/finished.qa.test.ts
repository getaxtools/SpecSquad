/**
 * QA probes for the Finished view: board columns, the Done percentage,
 * isRealArchiveDate boundaries, archive-only repos, purity of toFinished, and
 * the read-only guarantee.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRealArchiveDate, loadProject } from '@specsquad/core';
import { COLUMNS, MAX_ARCHIVED_CARDS, toBoardModel, type CardModel } from '../src/model.js';
import { countFinished, toFinished } from '../src/finished.js';
import { mkdtempReal } from '@test/tmp';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function emptyRepo(): Promise<string> {
  const d = await mkdtempReal('specsquad-finqa-');
  dirs.push(d);
  return d;
}
const put = async (root: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};
const DONE = '## 1. A\n- [x] 1.1 Fix typo in docs\n';
const archive = (d: string, folder: string, tasks = DONE) =>
  Promise.all([put(d, `openspec/changes/archive/${folder}/proposal.md`, '# p\n'), put(d, `openspec/changes/archive/${folder}/tasks.md`, tasks)]);
const live = (d: string, id: string, tasks: string) =>
  Promise.all([put(d, `openspec/changes/${id}/proposal.md`, '# p\n'), put(d, `openspec/changes/${id}/tasks.md`, tasks)]);
const allCards = (m: ReturnType<typeof toBoardModel>) => m.columns.flatMap((c) => c.cards);

function card(over: Partial<CardModel> & Pick<CardModel, 'id' | 'status'>): CardModel {
  return { dir: `openspec/changes/${over.id}`, done: 0, total: 0, tags: [], tierCounts: {}, files: [], tasks: [], tasksLoaded: true, ...over };
}

describe('probe 1: board columns still exist and are filled', () => {
  it('COLUMNS lists all six and the model fills done and archived', async () => {
    expect(COLUMNS.map((c) => c.status)).toEqual(['proposed', 'ready', 'in_progress', 'review', 'done', 'archived']);
    const d = await emptyRepo();
    await live(d, 'fin', DONE);
    await archive(d, '2026-02-10-old');
    const m = toBoardModel(await loadProject(d));
    expect(m.columns.map((c) => c.status)).toEqual(COLUMNS.map((c) => c.status));
    expect(m.columns.find((c) => c.status === 'done')!.cards.map((c) => c.id)).toEqual(['fin']);
    expect(m.columns.find((c) => c.status === 'archived')!.cards.map((c) => c.id)).toEqual(['old']);
  });

  it('the empty model still has all six columns', () => {
    expect(toBoardModel(undefined).columns).toHaveLength(6);
  });
});

describe('probe 2: the Done percentage cannot fall when a change completes', () => {
  it('doneTasks/totalTasks rise to 100% and totalTasks does not move', async () => {
    const d = await emptyRepo();
    await live(d, 'a', '## 1. A\n- [x] 1.1 Fix typo in docs\n- [ ] 1.2 Fix another typo\n');
    const before = toBoardModel(await loadProject(d)).summary;
    await live(d, 'a', '## 1. A\n- [x] 1.1 Fix typo in docs\n- [x] 1.2 Fix another typo\n');
    const after = toBoardModel(await loadProject(d)).summary;
    expect(before).toMatchObject({ doneTasks: 1, totalTasks: 2, finishedChanges: 0, finishedTasks: 0 });
    expect(after).toMatchObject({ doneTasks: 2, totalTasks: 2, finishedChanges: 1, finishedTasks: 2, activeChanges: 1 });
    expect(after.doneTasks / after.totalTasks).toBeGreaterThanOrEqual(before.doneTasks / before.totalTasks);
  });

  it('archiving the change removes it from done/total and adds it to finished', async () => {
    const d = await emptyRepo();
    await live(d, 'open', '## 1. A\n- [x] 1.1 Fix typo in docs\n- [ ] 1.2 Fix another typo\n');
    await archive(d, '2026-02-10-gone', '## 1. A\n- [x] 1.1 Fix typo in docs\n- [x] 1.2 Fix another typo\n- [x] 1.3 Third\n');
    const s = toBoardModel(await loadProject(d)).summary;
    expect(s).toMatchObject({ doneTasks: 1, totalTasks: 2, finishedChanges: 1, archivedChanges: 1, finishedTasks: 3, activeChanges: 1 });
  });

  it('a done change is finished AND still counted active; openTasks is zero for it', async () => {
    const d = await emptyRepo();
    await live(d, 'fin', DONE);
    const s = toBoardModel(await loadProject(d)).summary;
    expect(s).toMatchObject({ activeChanges: 1, inProgress: 0, inReview: 0, openTasks: 0, finishedChanges: 1, archivedChanges: 0, finishedTasks: 1 });
  });
});

describe('probe 3: isRealArchiveDate boundaries', () => {
  it('year boundary slack', () => {
    const nye = new Date('2026-12-31T23:59:59Z');
    expect(isRealArchiveDate('2027-01-01', nye)).toBe(true);
    expect(isRealArchiveDate('2027-01-02', nye)).toBe(false);
    const ny = new Date('2026-01-01T00:00:00Z');
    expect(isRealArchiveDate('2025-12-31', ny)).toBe(true);
    expect(isRealArchiveDate('2026-01-02', ny)).toBe(true);
    expect(isRealArchiveDate('2026-01-03', ny)).toBe(false);
  });

  it('the slack is the same whatever the time of day', () => {
    for (const t of ['2026-12-20T00:00:00Z', '2026-12-20T12:00:00Z', '2026-12-20T23:59:59.999Z']) {
      const today = new Date(t);
      expect(isRealArchiveDate('2026-12-21', today), t).toBe(true);
      expect(isRealArchiveDate('2026-12-22', today), t + ' +2d').toBe(t.includes('23:59') ? false : false);
    }
  });

  it('leap years', () => {
    const today = new Date('2026-12-20T00:00:00Z');
    expect(isRealArchiveDate('2000-02-29', today)).toBe(true); // divisible by 400
    expect(isRealArchiveDate('2024-02-29', today)).toBe(true);
    expect(isRealArchiveDate('2001-02-29', today)).toBe(false);
    expect(isRealArchiveDate('2100-02-29', new Date('2100-06-01T00:00:00Z'))).toBe(false); // century, not 400
    expect(isRealArchiveDate('2100-03-01', new Date('2100-06-01T00:00:00Z'))).toBe(true);
  });

  it('zero and overflowing fields', () => {
    const today = new Date('2026-12-20T00:00:00Z');
    for (const v of ['2026-00-10', '2026-01-00', '2026-01-32', '2026-12-32', '2026-06-31', '2026-09-31', '2026-11-31']) {
      expect(isRealArchiveDate(v, today), v).toBe(false);
    }
    for (const v of ['2026-01-31', '2026-03-31', '2026-05-31', '2026-06-30', '2026-12-01']) {
      expect(isRealArchiveDate(v, new Date('2027-01-01T00:00:00Z')), v).toBe(true);
    }
  });

  it('earliest-date boundary', () => {
    const today = new Date('2026-12-20T00:00:00Z');
    expect(isRealArchiveDate('2000-01-01', today)).toBe(true);
    expect(isRealArchiveDate('1999-12-31', today)).toBe(false);
    expect(isRealArchiveDate('0099-01-01', today)).toBe(false); // Date.UTC maps years 0-99 to 19xx
    expect(isRealArchiveDate('1970-01-01', today)).toBe(false);
  });

  it('not-ASCII-digit, whitespace and trailing newline forms are refused', () => {
    const today = new Date('2026-12-20T00:00:00Z');
    for (const v of ['2026-01-01\n', ' 2026-01-01', '2026-01-01 ', '２０２６-01-01', '2026-01-01T00:00:00Z', '+2026-01-01', '-2026-01-01']) {
      expect(isRealArchiveDate(v, today), JSON.stringify(v)).toBe(false);
    }
  });

  it('defaults to the real clock: yesterday is fine, next year is not', () => {
    const now = new Date();
    const iso = (t: Date) => t.toISOString().slice(0, 10);
    expect(isRealArchiveDate(iso(new Date(now.getTime() - 86_400_000)))).toBe(true);
    expect(isRealArchiveDate(iso(new Date(now.getTime() + 400 * 86_400_000)))).toBe(false);
  });

  it('on disk: a boundary folder keeps its date, a bad one keeps its whole name', async () => {
    const d = await emptyRepo();
    await archive(d, '2000-01-01-first');
    await archive(d, '1999-12-31-before');
    await archive(d, '2026-02-29-notleap');
    const p = await loadProject(d);
    expect(p.changes.find((c) => c.id === 'first')!.archivedAt).toBe('2000-01-01');
    expect(p.changes.find((c) => c.id === '1999-12-31-before')!.archivedAt).toBeUndefined();
    expect(p.changes.find((c) => c.id === '2026-02-29-notleap')!.archivedAt).toBeUndefined();
  });
});

describe('probe 4: archive-only repos', () => {
  it('only archived changes: nothing active, a dated group, no in-flight numbers', async () => {
    const d = await emptyRepo();
    await archive(d, '2026-02-10-a');
    await archive(d, '2026-03-10-b');
    const m = toBoardModel(await loadProject(d));
    expect(m.state).toBe('ok');
    expect(m.summary).toMatchObject({ activeChanges: 0, inProgress: 0, inReview: 0, openTasks: 0, doneTasks: 0, totalTasks: 0, finishedChanges: 2, archivedChanges: 2, finishedTasks: 2 });
    const groups = toFinished(allCards(m));
    expect(groups.map((g) => g.date)).toEqual(['2026-03-10', '2026-02-10']);
  });

  it('only invalid-dated archives: one undated group, a warning each, nothing dropped', async () => {
    const d = await emptyRepo();
    await archive(d, '2026-02-30-a');
    await archive(d, '2099-01-01-b');
    await archive(d, '1990-01-01-c');
    const m = toBoardModel(await loadProject(d));
    const groups = toFinished(allCards(m));
    expect(groups).toHaveLength(1);
    expect(groups[0]!.date).toBeUndefined();
    expect(groups[0]!.cards.map((c) => c.id)).toEqual(['1990-01-01-c', '2026-02-30-a', '2099-01-01-b']);
    expect(m.warnings.filter((w) => w.includes('not a real date'))).toHaveLength(3);
    expect(m.summary.finishedChanges).toBe(3);
  });

  it('an empty repo and a repo with no finished work give no groups', async () => {
    const d = await emptyRepo();
    await live(d, 'wip', '## 1. A\n- [ ] 1.1 Fix typo in docs\n');
    const m = toBoardModel(await loadProject(d));
    expect(toFinished(allCards(m))).toEqual([]);
    expect(m.summary).toMatchObject({ finishedChanges: 0, archivedChanges: 0, finishedTasks: 0 });
  });

  it('an archived change with zero tasks is still listed', async () => {
    const d = await emptyRepo();
    await archive(d, '2026-02-10-notasks', '# nothing\n');
    const groups = toFinished(allCards(toBoardModel(await loadProject(d))));
    expect(groups[0]!.cards[0]).toMatchObject({ id: 'notasks', done: 0, total: 0, kind: 'archived' });
  });

  it('every finished change appears in the view, however many are archived', async () => {
    const d = await emptyRepo();
    const n = MAX_ARCHIVED_CARDS + 5;
    for (let i = 0; i < n; i++) await archive(d, `2026-01-${String((i % 28) + 1).padStart(2, '0')}-c${String(i).padStart(2, '0')}`);
    const m = toBoardModel(await loadProject(d));
    expect(m.summary.archivedChanges).toBe(n);
    // The headline says n finished changes; the Finished view must be able to list n.
    expect(countFinished(m.finished)).toBe(n);
  });
});

describe('probe 5: toFinished is pure and stable', () => {
  const input = () => [
    card({ id: 'b', status: 'archived', archivedAt: '2026-01-05' }),
    card({ id: 'a', status: 'archived', archivedAt: '2026-01-05' }),
    card({ id: 'z', status: 'done' }),
    card({ id: 'y', status: 'done' }),
    card({ id: 'c', status: 'archived', archivedAt: '2026-03-01' }),
    card({ id: 'w', status: 'in_progress' }),
  ];

  it('does not reorder or modify the caller array or its cards', () => {
    const cards = input();
    const snapshot = JSON.stringify(cards);
    const ids = cards.map((c) => c.id);
    cards.forEach((c) => { Object.freeze(c); Object.freeze(c.tags); });
    Object.freeze(cards);
    expect(() => toFinished(cards)).not.toThrow();
    expect(cards.map((c) => c.id)).toEqual(ids);
    expect(JSON.stringify(cards)).toBe(snapshot);
  });

  it('repeated calls return equal, independent results', () => {
    const cards = input();
    const a = toFinished(cards);
    const b = toFinished(cards);
    expect(b).toEqual(a);
    a[0]!.cards.length = 0;
    a.pop();
    expect(toFinished(cards)).toEqual(b);
  });

  it('order of the input does not change the output', () => {
    const fwd = toFinished(input());
    const rev = toFinished(input().reverse());
    expect(rev).toEqual(fwd);
  });

  it('mutating a returned card does not reach the input card', () => {
    const cards = input();
    const out = toFinished(cards);
    out[0]!.cards[0]!.id = 'hacked';
    expect(cards.map((c) => c.id)).not.toContain('hacked');
  });

  it('mutating a returned tags array does not reach the input card', () => {
    const cards = [card({ id: 't', status: 'done', tags: ['x'] })];
    toFinished(cards)[0]!.cards[0]!.tags.push('leak');
    expect(cards[0]!.tags).toEqual(['x']);
  });

  it('sorts by id deterministically, including mixed case and digits', () => {
    const ids = ['b', 'B', 'a', 'A', 'a10', 'a2', 'a-1'];
    const out = toFinished(ids.map((id) => card({ id, status: 'done' })));
    const one = out[0]!.cards.map((c) => c.id);
    const two = toFinished([...ids].reverse().map((id) => card({ id, status: 'done' })))[0]!.cards.map((c) => c.id);
    expect(two).toEqual(one);
    expect(new Set(one).size).toBe(ids.length);
  });
});

describe('probe 6: nothing outside the writable set changes', () => {
  async function snapshot(root: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          out[path.relative(root, p) + '/'] = '';
          await walk(p);
        } else {
          const s = await stat(p);
          out[path.relative(root, p)] = `${s.size}:${s.mtimeMs}:${(await readFile(p)).toString('base64')}`;
        }
      }
    };
    await walk(root);
    return out;
  }

  it('loading, modelling and grouping touches no file, including bad archive names', async () => {
    const d = await emptyRepo();
    await live(d, 'fin', DONE);
    await archive(d, '2026-02-10-ok');
    await archive(d, '2026-02-30-bad');
    await archive(d, '9999-99-99-far');
    const before = await snapshot(d);
    const m = toBoardModel(await loadProject(d));
    toFinished(allCards(m));
    toBoardModel(await loadProject(d), undefined, { vocabulary: 'jira' } as never);
    expect(await snapshot(d)).toEqual(before);
  });

  it('finished.ts has no fs, child_process or network imports', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/finished.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/\b(writeFile|appendFile|unlink|rename|fetch|exec|spawn)\b\s*\(/);
  });
});

describe('webview wording', () => {
  const src = readFileSync(fileURLToPath(new URL('../webview/board.ts', import.meta.url)), 'utf8');

  it('the empty state does not hard-code the article before the epic word', () => {
    // vocabularies 'ado' and 'jira' call the epic level "Epic", so "A epic" is wrong.
    expect(/`[^`]*\bA \$\{v\.levels\.epic/.test(src), "webview/board.ts renderFinished: `A ${epic}` gives \"A epic\" for ado/jira").toBe(false);
  });

  it('the board no longer draws done or archived columns, and the finished toggle is Tasks-only', () => {
    expect(src).toMatch(/FINISHED_STATUSES = new Set\(\['done', 'archived'\]\)/);
    expect(src).toMatch(/if \(state\.view === 'tasks'\) \{\s*const finished = el\('label', 'toggle'\)/);
  });
});
