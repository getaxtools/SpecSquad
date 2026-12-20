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
  for (const s of out) s.status = s.done === 0 ? 'ready' : s.done === s.total ? 'done' : 'in_progress';
  return out;
}
