/**
 * Stories: one section of a change's tasks.md, with a status of its own.
 *
 * Its own file, not model.ts, because the webview bundles for the browser and
 * model.ts imports core, which is Node-only. Everything here is pure data, so
 * both the host and the webview can use it.
 */
import type { TaskModel } from './model.js';

/**
 * A story is one section of a change's tasks.md, with a status of its own.
 *
 * OpenSpec has no status below the change: a task is a checkbox and a change is
 * `in_progress` from the first tick to the last. So a section whose tasks are
 * all done used to be drawn as struck-out rows inside a column saying In
 * progress, which is the board saying "in progress" about finished work.
 *
 * Derived for display only. Nothing here is written, and `deriveStatus`, the
 * queue and every existing count are untouched.
 */
export interface StoryModel {
  /** The section heading as tasks.md writes it; '' for tasks before any heading. */
  name: string;
  status: 'ready' | 'in_progress' | 'done';
  done: number;
  total: number;
  tasks: TaskModel[];
}

/**
 * Group a card's tasks into stories, in file order.
 *
 * Sections do not nest: the parser carries one running heading string, so this
 * is deliberately one level deep. Tasks written before any heading share the
 * empty name, which is an ordinary case and not a parse failure.
 */
export function toStories(tasks: readonly TaskModel[]): StoryModel[] {
  const out: StoryModel[] = [];
  let current: StoryModel | undefined;
  for (const t of tasks) {
    if (!current || current.name !== t.section) {
      current = { name: t.section, status: 'ready', done: 0, total: 0, tasks: [] };
      out.push(current);
    }
    current.tasks.push(t);
    current.total++;
    if (t.done) current.done++;
  }
  for (const s of out) s.status = storyStatus(s.done, s.total);
  return out;
}

/**
 * How far along a group of tasks is, from its own ticks.
 *
 * One rule, used for a section and for a whole change focused as one, so the
 * two can never disagree about what "done" means. An empty group reads ready,
 * not done: a change with no tasks has not finished anything.
 */
function storyStatus(done: number, total: number): StoryModel['status'] {
  return done === 0 ? 'ready' : done === total ? 'done' : 'in_progress';
}

/**
 * A focused story's tasks, split into the three columns a board shows.
 *
 * Three, not four. A task in OpenSpec is a checkbox, so "done" is the file's
 * own answer. "Started" can be derived, because a run record carries a task
 * key, and a task dispatched but not yet ticked is a real state. Review cannot:
 * the review record carries a change id and no task key, so a review column
 * would move every task of a change at once and name a state the data does not
 * hold.
 *
 * `started` is the set of task keys with a run record. Empty is the ordinary
 * case: a repo that has never dispatched a task through SpecSquad has no
 * `.specsquad/decisions.jsonl` at all.
 */
export interface StoryColumns {
  todo: TaskModel[];
  prog: TaskModel[];
  done: TaskModel[];
}

export function toColumns(tasks: readonly TaskModel[], started: ReadonlySet<string> = new Set()): StoryColumns {
  const cols: StoryColumns = { todo: [], prog: [], done: [] };
  for (const t of tasks) {
    // Done wins over started: a ticked task is finished whatever was recorded
    // before it, and a task must land in exactly one column.
    if (t.done) cols.done.push(t);
    else if (started.has(t.key)) cols.prog.push(t);
    else cols.todo.push(t);
  }
  return cols;
}

/**
 * What a stored focus points at, once the model has arrived.
 *
 * Three answers, not two, because "the tasks have not arrived yet" and "the
 * story is gone" look identical from the outside and must not be treated
 * alike. A card's tasks are only sent once it is expanded, so the first model
 * after a reload carries none: treating that as gone would erase the focus the
 * reload was meant to restore.
 */
export type FocusState =
  | { kind: 'loading' }
  | { kind: 'gone' }
  /** `whole` marks a focus on an entire change rather than one of its sections. */
  | { kind: 'ok'; story: StoryModel; whole?: boolean };

/**
 * Resolve a stored focus.
 *
 * An empty `storyName` means the whole change: every task in it, in one set of
 * columns.
 *
 * A section name *can* be empty — tasks written before any heading carry one,
 * and a heading of bare hashes trims to nothing — so the empty string is not a
 * value only this meaning can hold. It is safe anyway: the tasks shown are
 * always the focused card's own, so `''` can never name another change's work.
 * An unnamed section simply folds into the whole-change view, and no path in
 * the board offers Focus on one: `renderStory` returns early for it.
 */
export function resolveFocus(
  card: { id?: string; tasks: readonly TaskModel[]; tasksLoaded: boolean } | undefined,
  storyName: string,
): FocusState {
  if (!card) return { kind: 'gone' };
  if (!card.tasksLoaded) return { kind: 'loading' };
  if (storyName === '') {
    const tasks = card.tasks;
    const done = tasks.filter((t) => t.done).length;
    return {
      kind: 'ok',
      whole: true,
      story: { name: '', tasks: [...tasks], done, total: tasks.length, status: storyStatus(done, tasks.length) },
    };
  }
  const story = toStories(card.tasks).find((s) => s.name === storyName);
  return story ? { kind: 'ok', story } : { kind: 'gone' };
}
