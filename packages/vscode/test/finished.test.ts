/**
 * The Finished view: changes that are done or archived, grouped by when they
 * finished, and the counts they used to be left out of.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProject } from '@specsquad/core';
import { MAX_ARCHIVED_CARDS, toBoardModel, type CardModel } from '../src/model.js';
import { countAllFinished, countFinished, MAX_FINISHED_SENT, toFinished } from '../src/finished.js';
import { mkdtempReal } from '@test/tmp';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function emptyRepo(): Promise<string> {
  const d = await mkdtempReal('specsquad-fin-');
  dirs.push(d);
  return d;
}
const put = async (root: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};

/** A card with just the fields `toFinished` reads. */
function card(over: Partial<CardModel> & Pick<CardModel, 'id' | 'status'>): CardModel {
  return {
    dir: `openspec/changes/${over.id}`,
    done: 0,
    total: 0,
    tags: [],
    tierCounts: {},
    files: [{ kind: 'proposal', label: 'proposal' }],
    tasks: [],
    tasksLoaded: true,
    ...over,
  };
}

describe('toFinished', () => {
  it('keeps only done and archived changes', () => {
    const groups = toFinished([
      card({ id: 'a', status: 'in_progress' }),
      card({ id: 'b', status: 'done' }),
      card({ id: 'c', status: 'archived', archivedAt: '2026-01-05' }),
      card({ id: 'd', status: 'ready' }),
      card({ id: 'e', status: 'proposed' }),
      card({ id: 'f', status: 'review' }),
    ]);
    expect(groups.flatMap((g) => g.cards.map((c) => c.id))).toEqual(['c', 'b']);
    expect(countFinished(groups)).toBe(2);
  });

  it('groups by date, newest first, with the undated group last', () => {
    const groups = toFinished([
      card({ id: 'old', status: 'archived', archivedAt: '2026-01-05' }),
      card({ id: 'new', status: 'archived', archivedAt: '2026-03-01' }),
      card({ id: 'same', status: 'archived', archivedAt: '2026-03-01' }),
      card({ id: 'nodate', status: 'done' }),
    ]);
    expect(groups.map((g) => g.date)).toEqual(['2026-03-01', '2026-01-05', undefined]);
    // Within one date, ids sort, so the order is the same on every load.
    expect(groups[0]!.cards.map((c) => c.id)).toEqual(['new', 'same']);
    expect(groups[2]!.cards.map((c) => c.id)).toEqual(['nodate']);
  });

  it('marks which kind of finished each change is', () => {
    const groups = toFinished([
      card({ id: 'arch', status: 'archived', archivedAt: '2026-01-05' }),
      card({ id: 'done', status: 'done' }),
    ]);
    const kinds = Object.fromEntries(groups.flatMap((g) => g.cards.map((c) => [c.id, c.kind])));
    expect(kinds).toEqual({ arch: 'archived', done: 'done' });
  });

  it('carries counts and tags through', () => {
    const groups = toFinished([card({ id: 'x', status: 'done', done: 4, total: 4, tags: ['vscode', 'ux'] })]);
    expect(groups[0]!.cards[0]).toMatchObject({ done: 4, total: 4, tags: ['vscode', 'ux'], dir: 'openspec/changes/x' });
  });

  it('is empty for a repo with nothing finished', () => {
    expect(toFinished([card({ id: 'a', status: 'in_progress' })])).toEqual([]);
    expect(toFinished([])).toEqual([]);
    expect(countFinished([])).toBe(0);
  });

  it('sorts the whole undated group by id', () => {
    const groups = toFinished([
      card({ id: 'zeta', status: 'done' }),
      card({ id: 'alpha', status: 'done' }),
      card({ id: 'mid', status: 'done' }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.cards.map((c) => c.id)).toEqual(['alpha', 'mid', 'zeta']);
  });
});

describe('the list sent to the webview is capped', () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      card({ id: `c${String(i).padStart(3, '0')}`, status: 'archived', archivedAt: `2026-02-${String((i % 28) + 1).padStart(2, '0')}` }),
    );

  it('keeps at most MAX_FINISHED_SENT cards', () => {
    const cards = many(MAX_FINISHED_SENT + 50);
    expect(countFinished(toFinished(cards))).toBe(MAX_FINISHED_SENT);
    // The true total is still knowable, so the view can say what it left out.
    expect(countAllFinished(cards)).toBe(MAX_FINISHED_SENT + 50);
  });

  it('keeps the newest and drops the oldest', () => {
    const groups = toFinished(
      [
        card({ id: 'newest', status: 'archived', archivedAt: '2026-03-01' }),
        card({ id: 'middle', status: 'archived', archivedAt: '2026-02-01' }),
        card({ id: 'oldest', status: 'archived', archivedAt: '2026-01-01' }),
      ],
      2,
    );
    expect(groups.flatMap((g) => g.cards.map((c) => c.id))).toEqual(['newest', 'middle']);
  });

  it('drops whole cards, never leaving an empty group or a half card', () => {
    const groups = toFinished(
      [
        card({ id: 'a', status: 'archived', archivedAt: '2026-03-01' }),
        card({ id: 'b', status: 'archived', archivedAt: '2026-03-01' }),
        card({ id: 'c', status: 'archived', archivedAt: '2026-01-01' }),
      ],
      2,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.cards.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('handles a limit of nothing', () => {
    expect(toFinished(many(5), 0)).toEqual([]);
    expect(toFinished(many(5), -1)).toEqual([]);
  });

  it('counts only finished changes in the total', () => {
    expect(countAllFinished([card({ id: 'a', status: 'in_progress' }), card({ id: 'b', status: 'done' })])).toBe(1);
    expect(countAllFinished([])).toBe(0);
  });
});

describe('a card links only what the host can open', () => {
  it('carries the change files through, so the view can tell', () => {
    const withProposal = toFinished([card({ id: 'a', status: 'done' })]);
    expect(withProposal[0]!.cards[0]!.files).toEqual([{ kind: 'proposal', label: 'proposal' }]);
    // A change archived without a proposal.md has nothing to open; the view
    // renders plain text rather than a link the host would silently drop.
    const without = toFinished([card({ id: 'b', status: 'done', files: [] })]);
    expect(without[0]!.cards[0]!.files).toEqual([]);
  });

  it('copies the files array rather than sharing it', () => {
    const c = card({ id: 'a', status: 'done' });
    const out = toFinished([c])[0]!.cards[0]!;
    out.files.push({ kind: 'tasks', label: 'tasks' });
    expect(c.files).toHaveLength(1);
  });
});

describe('finished work on a real repo', () => {
  it('lists archived changes with the date from their folder (1.1, 1.2)', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/archive/2026-02-10-shipped/proposal.md', '# s\n');
    await put(d, 'openspec/changes/archive/2026-02-10-shipped/tasks.md', '## 1. A\n- [x] 1.1 Do it\n');
    await put(d, 'openspec/changes/live/proposal.md', '# l\n');
    await put(d, 'openspec/changes/live/tasks.md', '## 1. A\n- [ ] 1.1 Later\n');
    const m = toBoardModel(await loadProject(d));
    const groups = toFinished(m.columns.flatMap((c) => c.cards));
    expect(groups).toEqual([
      expect.objectContaining({ date: '2026-02-10', cards: [expect.objectContaining({ id: 'shipped', kind: 'archived' })] }),
    ]);
  });

  it('lists a change that is done but never archived, as this repo records them (1.3)', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/finished/proposal.md', '# f\n');
    await put(d, 'openspec/changes/finished/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    const m = toBoardModel(await loadProject(d));
    const groups = toFinished(m.columns.flatMap((c) => c.cards));
    expect(groups).toHaveLength(1);
    expect(groups[0]!.date).toBeUndefined();
    expect(groups[0]!.cards[0]).toMatchObject({ id: 'finished', kind: 'done' });
  });

  it('counts finished and archived changes in the totals (2.1)', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/archive/2026-02-10-one/proposal.md', '# a\n');
    await put(d, 'openspec/changes/archive/2026-02-10-one/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n- [x] 1.2 Fix another typo\n');
    await put(d, 'openspec/changes/two/proposal.md', '# b\n');
    await put(d, 'openspec/changes/two/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    await put(d, 'openspec/changes/three/proposal.md', '# c\n');
    await put(d, 'openspec/changes/three/tasks.md', '## 1. A\n- [ ] 1.1 Later\n');
    const s = toBoardModel(await loadProject(d)).summary;
    expect(s.finishedChanges).toBe(2);
    expect(s.archivedChanges).toBe(1);
    expect(s.finishedTasks).toBe(3);
  });

  it('keeps in progress and in review meaning what they meant (2.2)', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/archive/2026-02-10-gone/proposal.md', '# g\n');
    await put(d, 'openspec/changes/archive/2026-02-10-gone/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    await put(d, 'openspec/changes/busy/proposal.md', '# b\n');
    await put(d, 'openspec/changes/busy/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n- [ ] 1.2 Later\n');
    const s = toBoardModel(await loadProject(d)).summary;
    expect(s.inProgress).toBe(1);
    expect(s.inReview).toBe(0);
    // An archived change is still no part of any in-flight number.
    expect(s.activeChanges).toBe(1);
    expect(s.totalTasks).toBe(2);
  });

  it('lists every archived change, though the board column stays capped', async () => {
    const d = await emptyRepo();
    // Two more than the cap, so the view has something to be honest about.
    for (let i = 0; i < MAX_ARCHIVED_CARDS + 2; i++) {
      const id = `2026-02-${String((i % 28) + 1).padStart(2, '0')}-change-${String(i).padStart(2, '0')}`;
      await put(d, `openspec/changes/archive/${id}/proposal.md`, '# a\n');
      await put(d, `openspec/changes/archive/${id}/tasks.md`, '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    }
    const m = toBoardModel(await loadProject(d));
    const archived = m.columns.find((c) => c.status === 'archived')!;
    // The cap is the model's, and it records the remainder rather than dropping
    // it silently. The Finished view reads that count and says so on screen.
    expect(archived.cards).toHaveLength(MAX_ARCHIVED_CARDS);
    expect(archived.hidden).toBe(2);
    // The Finished view reads m.finished, which is built from every change, so
    // the cap that keeps the board narrow does not hide work from the one view
    // where archived work can be read at all.
    expect(countFinished(m.finished)).toBe(MAX_ARCHIVED_CARDS + 2);
    expect(m.summary.archivedChanges).toBe(MAX_ARCHIVED_CARDS + 2);
  });

  it('does not write to openspec/ while reading finished work (4.5)', async () => {
    const d = await emptyRepo();
    await put(d, 'openspec/changes/archive/2026-02-10-x/proposal.md', '# x\n');
    await put(d, 'openspec/changes/archive/2026-02-10-x/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    const file = path.join(d, 'openspec/changes/archive/2026-02-10-x/tasks.md');
    const before = readFileSync(file, 'utf8');
    const m = toBoardModel(await loadProject(d));
    toFinished(m.columns.flatMap((c) => c.cards));
    expect(readFileSync(file, 'utf8')).toBe(before);
  });
});

describe('finished.ts stays browser-safe', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/finished.ts', import.meta.url)), 'utf8');

  it('imports nothing but a type from model.ts', () => {
    // The webview bundles for the browser; model.ts imports core, which is
    // Node-only. A value import here breaks the bundle, not the typecheck.
    const imports = [...src.matchAll(/^import .*$/gm)].map((m) => m[0]);
    expect(imports).toEqual(["import type { CardModel, FileLink } from './model.js';"]);
    expect(src).not.toMatch(/from 'node:/);
    expect(src).not.toMatch(/@specsquad\/core/);
  });
});
