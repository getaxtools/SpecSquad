/**
 * The vocabulary the board speaks, and the stories it groups tasks into.
 *
 * Both are pure: no vscode, no disk. The host reads a setting and passes the
 * name in, and the webview asks for labels — so everything worth getting wrong
 * is testable here.
 */
import { describe, expect, it } from 'vitest';
import { parseMessage } from '../src/messages.js';
import {
  VOCABULARIES,
  VOCABULARY_NAMES,
  levelLabel,
  openSpecTerm,
  plural,
  statusLabel,
  vocabulary,
  type Level,
} from '../src/vocabulary.js';
import { noOpenSpecModel, toBoardModel, type TaskModel } from '../src/model.js';
import { resolveFocus, toColumns, toStories } from '../src/stories.js';
import { loadProject } from '@specsquad/core';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));

const LEVELS: Level[] = ['epic', 'story', 'task', 'area'];

describe('vocabulary', () => {
  it('knows the three it offers, with OpenSpec first', () => {
    expect(VOCABULARIES.map((v) => v.id)).toEqual(['openspec', 'ado', 'jira']);
    expect([...VOCABULARY_NAMES].sort()).toEqual(['ado', 'jira', 'openspec']);
  });

  it('names every level in every vocabulary', () => {
    for (const v of VOCABULARIES) {
      for (const level of LEVELS) {
        expect(v.levels[level], `${v.id}.${level}`).toBeTruthy();
      }
      for (const col of ['todo', 'prog', 'done'] as const) {
        expect(v.columns[col], `${v.id}.${col}`).toBeTruthy();
      }
    }
  });

  it.each([
    ['openspec', 'Change'],
    ['ado', 'Epic'],
    ['jira', 'Epic'],
  ])('%s calls a change %s', (name, epic) => {
    expect(vocabulary(name).levels.epic).toBe(epic);
  });

  it('calls a task a sub-task only in Jira', () => {
    expect(vocabulary('jira').levels.task).toBe('Sub-task');
    expect(vocabulary('ado').levels.task).toBe('Task');
    expect(vocabulary('openspec').levels.task).toBe('Task');
  });

  // A capability is an area of behaviour that outlives the changes touching it,
  // and tasks do not hang from it, so no vocabulary may call it a story.
  it('never calls a capability a story', () => {
    for (const v of VOCABULARIES) {
      expect(v.levels.area, v.id).not.toBe(v.levels.story);
    }
  });

  it.each([undefined, '', 'ADO', 'azure-devops', 'nonsense', '__proto__', 'constructor'])(
    'falls back to OpenSpec for %o rather than showing blanks',
    (bad) => {
      const v = vocabulary(bad as string | undefined);
      expect(v.id).toBe('openspec');
      expect(v.levels.epic).toBe('Change');
    },
  );

  describe('levelLabel', () => {
    it('gives the chosen word and OpenSpec own word beside it', () => {
      expect(levelLabel(vocabulary('ado'), 'epic')).toEqual({ chosen: 'Epic', openSpec: 'change' });
      expect(levelLabel(vocabulary('jira'), 'area')).toEqual({ chosen: 'Component', openSpec: 'capability' });
    });

    // On OpenSpec the two would be the same word twice, which is noise.
    it('says nothing twice when the user is already on OpenSpec', () => {
      for (const level of LEVELS) {
        expect(levelLabel(vocabulary('openspec'), level).openSpec, level).toBeUndefined();
      }
    });

    it('keeps OpenSpec own word available whatever is chosen', () => {
      expect(openSpecTerm('story')).toBe('section');
      expect(openSpecTerm('task')).toBe('task');
    });

    // The point of showing both: the board teaches the format instead of hiding it.
    it('shows the OpenSpec word for every level a non-OpenSpec vocabulary renames', () => {
      for (const v of VOCABULARIES.filter((x) => x.id !== 'openspec')) {
        for (const level of LEVELS) {
          const { chosen, openSpec } = levelLabel(v, level);
          if (chosen !== vocabulary('openspec').levels[level]) {
            expect(openSpec, `${v.id}.${level}`).toBeTruthy();
          }
        }
      }
    });
  });

  describe('statusLabel', () => {
    it.each([
      ['ado', 'in_progress', 'Active'],
      ['ado', 'done', 'Closed'],
      ['jira', 'in_progress', 'In Progress'],
      ['jira', 'review', 'In Review'],
      ['openspec', 'in_progress', 'In progress'],
    ])('%s names %s as %s', (name, status, label) => {
      expect(statusLabel(vocabulary(name), status)).toBe(label);
    });

    it('names every status core can derive, in every vocabulary', () => {
      for (const v of VOCABULARIES) {
        for (const st of ['proposed', 'ready', 'in_progress', 'review', 'done', 'archived']) {
          expect(statusLabel(v, st), `${v.id}.${st}`).toBeTruthy();
        }
      }
    });

    it('passes an unknown status through rather than blanking it', () => {
      expect(statusLabel(vocabulary('ado'), 'invented')).toBe('invented');
    });
  });
});

const task = (section: string, done: boolean, n = ''): TaskModel => ({
  key: `k${section}${n}${done}`,
  ref: `r#${n}`,
  number: n,
  section,
  text: `task ${n}`,
  done,
  line: 1,
  tier: 'standard',
  model: 'sonnet',
  effort: 'medium',
  source: 'default',
  reason: 'default',
  next: false,
});

describe('toStories', () => {
  it('groups tasks by their section, in file order', () => {
    const s = toStories([task('A', true, '1'), task('A', false, '2'), task('B', false, '3')]);
    expect(s.map((x) => x.name)).toEqual(['A', 'B']);
    expect(s[0]!.tasks).toHaveLength(2);
    expect(s[1]!.tasks).toHaveLength(1);
  });

  it('counts done and total per story', () => {
    const [a] = toStories([task('A', true, '1'), task('A', true, '2'), task('A', false, '3')]);
    expect(a).toMatchObject({ done: 2, total: 3 });
  });

  // The whole point: a finished section inside an unfinished change reads Done,
  // not as struck-out rows under In progress.
  it('calls a fully ticked story done, whatever its change is doing', () => {
    const s = toStories([task('A', true, '1'), task('A', true, '2'), task('B', false, '3')]);
    expect(s[0]!.status).toBe('done');
    expect(s[1]!.status).toBe('ready');
  });

  it.each([
    [[true, true], 'done'],
    [[false, false], 'ready'],
    [[true, false], 'in_progress'],
    [[false, true], 'in_progress'],
  ])('%o is %s', (ticks, status) => {
    const [s] = toStories((ticks as boolean[]).map((d, i) => task('A', d, String(i))));
    expect(s!.status).toBe(status);
  });

  it('handles tasks written before any heading, which carry no section', () => {
    const s = toStories([task('', false, '1'), task('A', false, '2')]);
    expect(s.map((x) => x.name)).toEqual(['', 'A']);
  });

  it('is empty for a change with no tasks', () => {
    expect(toStories([])).toEqual([]);
  });

  // The parser carries one running heading, so a heading that comes back later
  // is a new run of tasks, not a reopened group. Keeping file order means the
  // board always reads in the same order as tasks.md.
  it('starts a new story when a section name comes back after another', () => {
    const s = toStories([task('A', true, '1'), task('B', false, '2'), task('A', false, '3')]);
    expect(s.map((x) => x.name)).toEqual(['A', 'B', 'A']);
    expect(s[0]!.status).toBe('done');
    expect(s[2]!.status).toBe('ready');
  });

  it('accounts for every task exactly once', () => {
    const tasks = [task('A', true, '1'), task('A', false, '2'), task('B', true, '3'), task('', false, '4')];
    const s = toStories(tasks);
    expect(s.flatMap((x) => x.tasks)).toEqual(tasks);
    expect(s.reduce((n, x) => n + x.total, 0)).toBe(tasks.length);
  });
});

describe('the model carries the vocabulary', () => {
  it('defaults to OpenSpec when the setting is unset', async () => {
    const m = toBoardModel(await loadProject(FIXTURE));
    expect(m.vocabulary).toBe('openspec');
  });

  it.each(['ado', 'jira', 'openspec'])('carries %s through', async (name) => {
    const m = toBoardModel(await loadProject(FIXTURE), undefined, { vocabulary: name });
    expect(m.vocabulary).toBe(name);
  });

  // The setting is a string a user or an older version can write, so a value
  // this build does not know must not reach the webview as-is.
  it.each(['nonsense', '__proto__', 'ADO', ''])('resolves %o to openspec before sending', async (bad) => {
    const m = toBoardModel(await loadProject(FIXTURE), undefined, { vocabulary: bad });
    expect(m.vocabulary).toBe('openspec');
  });

  it('is set even on a board with no openspec folder', () => {
    expect(noOpenSpecModel('demo').vocabulary).toBe('openspec');
  });
});

// The webview bundles for the browser, so anything it imports at runtime must
// not reach core, which is Node-only. toStories lives apart from model.ts for
// exactly this reason; a stray import here breaks the bundle, not the tests.
describe('the webview only imports browser-safe code', () => {
  it('stories.ts pulls in nothing from core', async () => {
    const src = await readFile(new URL('../src/stories.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/@specsquad\/core/);
    expect(src).not.toMatch(/from 'node:/);
  });

  it('vocabulary.ts pulls in nothing at all', async () => {
    const src = await readFile(new URL('../src/vocabulary.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/^import /m);
  });

  it('the webview imports model.ts for types only', async () => {
    const src = await readFile(new URL('../webview/board.ts', import.meta.url), 'utf8');
    const line = src.split('\n').find((l) => l.includes("from '../src/model.js'"));
    expect(line, 'board.ts imports model.js').toBeTruthy();
    expect(line, 'a value import of model.js drags core into the browser bundle').toMatch(/^import type /);
  });
});

describe('toColumns', () => {
  const t1 = task('A', false, '1');
  const t2 = task('A', false, '2');
  const t3 = task('A', true, '3');

  it('puts a ticked task in done and an untouched one in to do', () => {
    const c = toColumns([t1, t3]);
    expect(c.todo).toEqual([t1]);
    expect(c.done).toEqual([t3]);
    expect(c.prog).toEqual([]);
  });

  // A run record is the only per-task sign that work began: tasks.md records
  // that a task is done, never that it started.
  it('a dispatched, unticked task is started', () => {
    const c = toColumns([t1, t2], new Set([t2.key]));
    expect(c.todo).toEqual([t1]);
    expect(c.prog).toEqual([t2]);
  });

  it('a ticked task stays done even with a run record', () => {
    const c = toColumns([t3], new Set([t3.key]));
    expect(c.done).toEqual([t3]);
    expect(c.prog).toEqual([]);
  });

  // The honest default: most repos have dispatched nothing, so the middle
  // column is empty and must say why rather than look broken.
  it('is all to-do and done when nothing was ever dispatched', () => {
    const c = toColumns([t1, t2, t3]);
    expect(c.prog).toEqual([]);
    expect(c.todo).toHaveLength(2);
    expect(c.done).toHaveLength(1);
  });

  it('puts every task in exactly one column', () => {
    const tasks = [t1, t2, t3, task('A', true, '4')];
    const c = toColumns(tasks, new Set([t2.key]));
    expect([...c.todo, ...c.prog, ...c.done]).toHaveLength(tasks.length);
    expect(new Set([...c.todo, ...c.prog, ...c.done]).size).toBe(tasks.length);
  });

  it('keeps file order inside a column', () => {
    const c = toColumns([t1, t3, t2]);
    expect(c.todo).toEqual([t1, t2]);
  });

  it('is empty for no tasks', () => {
    expect(toColumns([])).toEqual({ todo: [], prog: [], done: [] });
  });

  it('names a column in every vocabulary', () => {
    for (const v of VOCABULARIES) {
      for (const k of ['todo', 'prog', 'done'] as const) {
        expect(v.columns[k], `${v.id}.${k}`).toBeTruthy();
      }
    }
  });
});

describe('startedKeys on the model', () => {
  it('is empty for a repo that has dispatched nothing', async () => {
    const m = toBoardModel(await loadProject(FIXTURE));
    expect(m.startedKeys).toEqual([]);
  });
});

// The point of the whole change: a finished section inside an unfinished change
// used to be drawn as struck-out rows under a column saying In progress.
describe('a finished story inside an unfinished change', () => {
  it('reads done while its change is still in progress', () => {
    const tasks = [task('1. Setup', true, '1.1'), task('1. Setup', true, '1.2'), task('2. Build', false, '2.1')];
    const stories = toStories(tasks);
    expect(stories[0]).toMatchObject({ name: '1. Setup', status: 'done', done: 2, total: 2 });
    // The change itself is not done: one task is unticked.
    expect(tasks.every((t) => t.done)).toBe(false);
  });

  it('leaves the change status and the queue alone', async () => {
    const project = await loadProject(FIXTURE);
    const before = project.changes.map((c) => c.status);
    const queueBefore = project.queue.map((q) => q.task.key);
    const m = toBoardModel(project);
    for (const col of m.columns) for (const card of col.cards) toStories(card.tasks);
    expect(project.changes.map((c) => c.status)).toEqual(before);
    expect(project.queue.map((q) => q.task.key)).toEqual(queueBefore);
  });

  it('renders a change whose tasks carry no section', () => {
    const stories = toStories([task('', false, '1'), task('', true, '2')]);
    expect(stories).toHaveLength(1);
    expect(stories[0]!.name).toBe('');
    expect(stories[0]!.status).toBe('in_progress');
  });
});

// A stored focus names a story by its heading text. Renaming the heading in
// tasks.md leaves the focus pointing at nothing, and the board must fall back
// to the whole change rather than showing an empty pane.
describe('a focused story that is gone', () => {
  it('is not found once its heading is renamed', () => {
    const before = toStories([task('4. Prove it', false, '4.1')]);
    expect(before.find((s) => s.name === '4. Prove it')).toBeTruthy();
    const after = toStories([task('4. Prove it works', false, '4.1')]);
    expect(after.find((s) => s.name === '4. Prove it')).toBeUndefined();
    // The change itself still has its tasks, so the board has something to show.
    expect(after).toHaveLength(1);
    expect(after[0]!.tasks).toHaveLength(1);
  });

  it('falls back cleanly when a change has no stories at all', () => {
    expect(toStories([]).find((s) => s.name === 'gone')).toBeUndefined();
  });

  // The webview looks the story up by name and returns undefined when it is
  // missing; this pins the lookup the render relies on.
  it('looks a story up by its exact name', () => {
    const stories = toStories([task('A', false, '1'), task('B', true, '2')]);
    expect(stories.find((s) => s.name === 'B')?.status).toBe('done');
    expect(stories.find((s) => s.name === 'b')).toBeUndefined();
  });
});

// The home view is the board itself: a summary over every change, the columns,
// and a card per change carrying its own progress and the areas it touches.
describe('the home view over several changes', () => {
  it('summarises every active change, with areas counted', async () => {
    const m = toBoardModel(await loadProject(FIXTURE));
    expect(m.summary.activeChanges).toBeGreaterThan(1);
    const cards = m.columns.flatMap((c) => c.cards).filter((c) => c.status !== 'archived');
    expect(cards.length).toBeGreaterThan(1);
    // Every card carries what the home view shows per epic.
    for (const c of cards) {
      expect(c.id, 'id').toBeTruthy();
      expect(typeof c.done, `${c.id} done`).toBe('number');
      expect(typeof c.total, `${c.id} total`).toBe('number');
      expect(Array.isArray(c.files), `${c.id} files`).toBe(true);
    }
    // At least one change names a capability, which is what the area chips show.
    expect(cards.some((c) => c.files.some((f) => f.capability))).toBe(true);
  });

  it('holds together for a repo with a single change', () => {
    const m = noOpenSpecModel('solo');
    expect(m.columns.flatMap((c) => c.cards)).toEqual([]);
    expect(m.summary.activeChanges).toBe(0);
    expect(m.vocabulary).toBe('openspec');
  });
});

// The focus survives a reload only if "not loaded yet" is told apart from
// "gone". The first model after a reload carries no tasks for any card, so
// treating that as gone erased the focus the reload was restoring.
describe('resolveFocus', () => {
  const loaded = { tasks: [task('A', false, '1'), task('B', true, '2')], tasksLoaded: true };

  it('finds the story once its tasks have arrived', () => {
    const r = resolveFocus(loaded, 'A');
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') expect(r.story.name).toBe('A');
  });

  it('says loading, not gone, while the tasks are still coming', () => {
    expect(resolveFocus({ tasks: [], tasksLoaded: false }, 'A').kind).toBe('loading');
  });

  it('says loading even when the card has no tasks yet at all', () => {
    expect(resolveFocus({ tasks: [], tasksLoaded: false }, 'anything').kind).toBe('loading');
  });

  it('says gone when the change itself is not there', () => {
    expect(resolveFocus(undefined, 'A').kind).toBe('gone');
  });

  it('says gone once the tasks are loaded and the story is missing', () => {
    expect(resolveFocus(loaded, 'renamed').kind).toBe('gone');
  });

  it('matches the story name exactly', () => {
    expect(resolveFocus(loaded, 'a').kind).toBe('gone');
    expect(resolveFocus(loaded, 'B').kind).toBe('ok');
  });
});

describe('plural', () => {
  it.each([
    ['Capability', 'Capabilities'],
    ['Story', 'Stories'],
    ['Epic', 'Epics'],
    ['Task', 'Tasks'],
    ['Sub-task', 'Sub-tasks'],
    ['Area Path', 'Area Paths'],
    ['Change', 'Changes'],
  ])('%s -> %s', (one, many) => {
    expect(plural(one)).toBe(many);
  });

  // "capabilitys" reached the summary line before this existed.
  it('never leaves a bare y+s for any level of any vocabulary', () => {
    for (const v of VOCABULARIES) {
      for (const lv of LEVELS) {
        expect(plural(v.levels[lv]), `${v.id}.${lv}`).not.toMatch(/[^aeiou]ys$/i);
      }
    }
  });

  it('keeps a vowel before y', () => {
    expect(plural('Day')).toBe('Days');
  });
});

// statusLabel takes a plain string, so a caller could reach an inherited
// property. The result goes straight into the page, where a function would
// render as "function Object() { [native code] }".
describe('statusLabel is prototype-safe', () => {
  it.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', 'prototype'])(
    'returns %o itself rather than something inherited',
    (key) => {
      for (const v of VOCABULARIES) {
        const out = statusLabel(v, key);
        expect(typeof out, `${v.id}.${key}`).toBe('string');
        expect(out, `${v.id}.${key}`).toBe(key);
      }
    },
  );

  it('still names every real status', () => {
    expect(statusLabel(vocabulary('ado'), 'in_progress')).toBe('Active');
    expect(statusLabel(vocabulary('jira'), 'review')).toBe('In Review');
  });
});

describe('switching the vocabulary from the board (setVocabulary)', () => {
  // The webview is untrusted: whatever it sends ends up in the user's global
  // settings, so only a vocabulary SpecSquad ships may get through.
  it('accepts each vocabulary SpecSquad ships', () => {
    for (const v of VOCABULARIES) {
      expect(parseMessage({ type: 'setVocabulary', id: v.id })).toEqual({ type: 'setVocabulary', id: v.id });
    }
  });

  it('refuses an id that is not one of them', () => {
    for (const id of ['', 'OpenSpec', 'ADO', 'azure-devops', 'nonsense', 'openspec ', ' jira']) {
      expect(parseMessage({ type: 'setVocabulary', id })).toBeUndefined();
    }
  });

  it('refuses a prototype key, so nothing walks up the prototype chain', () => {
    for (const id of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      expect(parseMessage({ type: 'setVocabulary', id })).toBeUndefined();
    }
  });

  it('refuses an id that is not a string', () => {
    for (const id of [undefined, null, 5, true, ['ado'], { id: 'ado' }]) {
      expect(parseMessage({ type: 'setVocabulary', id })).toBeUndefined();
    }
  });

  it('returns the id it checked, not a second read of the message', () => {
    // A getter that changes its answer must not let an unchecked value through.
    let reads = 0;
    const msg = {
      type: 'setVocabulary',
      get id() {
        reads++;
        return reads === 1 ? 'ado' : 'evil';
      },
    };
    expect(parseMessage(msg)).toEqual({ type: 'setVocabulary', id: 'ado' });
  });

  it('every shipped id is a plain lowercase name', () => {
    // What reaches `settings.json`; keeps a future vocabulary from carrying
    // punctuation into a config value.
    for (const v of VOCABULARIES) expect(v.id).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
  });
});
