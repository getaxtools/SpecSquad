import { randomBytes } from 'node:crypto';
import { Router, type Routing } from './engine/route.js';
import type { Policy } from './policy/schema.js';
import { taskRef, type Project } from './project.js';

export interface TierChange {
  ref: string;
  taskKey: string;
  changeId: string;
  text: string;
  from: Pick<Routing, 'tier' | 'model' | 'effort' | 'source' | 'reason'>;
  to: Pick<Routing, 'tier' | 'model' | 'effort' | 'source' | 'reason'>;
}

export interface DryRunResult {
  openTasks: number;
  changed: TierChange[];
  /** Open tasks per tier before and after. */
  before: Record<string, number>;
  after: Record<string, number>;
}

const pick = (r: Routing) => ({ tier: r.tier, model: r.model, effort: r.effort, source: r.source, reason: r.reason });

/**
 * Re-score every open task (not done, not archived) against a candidate policy,
 * keeping current overrides, and list the tasks whose tier, model or effort changes.
 */
export function dryRun(project: Project, candidate: Policy): DryRunResult {
  const router = new Router(candidate);
  const result: DryRunResult = { openTasks: 0, changed: [], before: Object.create(null) as Record<string, number>, after: Object.create(null) as Record<string, number> };
  for (const c of project.changes) {
    if (c.archived) continue;
    for (const t of c.tasks) {
      if (t.done) continue;
      result.openTasks++;
      const next = router.route(t, c, project.decisions.overrides.get(t.key)?.tier);
      result.before[t.routing.tier] = (result.before[t.routing.tier] ?? 0) + 1;
      result.after[next.tier] = (result.after[next.tier] ?? 0) + 1;
      if (next.tier !== t.routing.tier || next.model !== t.routing.model || next.effort !== t.routing.effort) {
        result.changed.push({ ref: taskRef(c.id, t.number, t.key), taskKey: t.key, changeId: c.id, text: t.text, from: pick(t.routing), to: pick(next) });
      }
    }
  }
  return result;
}

export function newRunId(): string {
  return randomBytes(6).toString('hex');
}

export const RUN_MARKER_PREFIX = 'specsquad-run:';
