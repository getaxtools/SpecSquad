import { readDecisions, type DecisionsState } from './decisions/store.js';
import { Router, type Routing } from './engine/route.js';
import { loadRepo } from './openspec/repo.js';
import { loadPolicy, type PolicyIssue } from './policy/load.js';
import type { Policy } from './policy/schema.js';
import type { Change, ChangeStatus, ParseWarning, Task } from './types.js';

export interface TaskView extends Task {
  routing: Routing;
}

export interface ChangeView extends Omit<Change, 'tasks'> {
  status: ChangeStatus;
  done: number;
  total: number;
  tasks: TaskView[];
}

export interface QueueEntry {
  rank: number;
  changeId: string;
  task: TaskView;
  reason: string;
}

export interface Project {
  root: string;
  policy: Policy;
  policySource: 'file' | 'builtin';
  policyIssues: PolicyIssue[];
  changes: ChangeView[];
  queue: QueueEntry[];
  /** Overrides whose task no longer exists, or whose tier is gone from the policy. */
  orphans: { taskKey: string; tier: string; problem: string }[];
  warnings: ParseWarning[];
  decisions: DecisionsState;
}

export class PolicyError extends Error {
  constructor(public readonly issues: PolicyIssue[]) {
    super(
      'routing policy is invalid:\n' +
        issues
          .filter((i) => i.severity === 'error')
          .map((i) => `  ${i.line ? `line ${i.line}: ` : ''}${i.path ? `${i.path}: ` : ''}${i.message}`)
          .join('\n'),
    );
  }
}

export function deriveStatus(change: Change, routings: Routing[], policy: Policy, reviewed: Set<string>): ChangeStatus {
  if (change.archived) return 'archived';
  const total = change.tasks.length;
  if (total === 0) return 'proposed';
  const done = change.tasks.filter((t) => t.done).length;
  if (done === 0) return 'ready';
  if (done < total) return 'in_progress';
  const reviewTiers = new Set(policy.review?.after_tiers ?? []);
  const needsReview = routings.some((r) => reviewTiers.has(r.tier));
  return needsReview && !reviewed.has(change.id) ? 'review' : 'done';
}

export function buildQueue(changes: ChangeView[], policy: Policy): QueueEntry[] {
  const maxParallel = policy.limits?.max_parallel ?? Infinity;
  const inProgress = changes.filter((c) => c.status === 'in_progress');
  const ready = changes.filter((c) => c.status === 'ready');
  const byId = (a: ChangeView, b: ChangeView) => a.id.localeCompare(b.id);
  inProgress.sort(byId);
  ready.sort(byId);

  const entries: QueueEntry[] = [];
  const push = (c: ChangeView, reason: string) => {
    const task = c.tasks.find((t) => !t.done);
    if (task) entries.push({ rank: entries.length + 1, changeId: c.id, task, reason });
  };
  for (const c of inProgress) push(c, `continues in-progress change (${c.done}/${c.total} done)`);
  const slots = Math.max(0, maxParallel - inProgress.length);
  ready.slice(0, slots).forEach((c, i) => push(c, `starts ready change (${inProgress.length + i + 1} of max ${maxParallel} in parallel)`));
  return entries;
}

/** Load repo + policy + decisions and compute everything the board and CLI show. */
export async function loadProject(root: string): Promise<Project> {
  const [repo, policyResult, decisions] = await Promise.all([loadRepo(root), loadPolicy(root), readDecisions(root)]);
  if (!policyResult.policy) throw new PolicyError(policyResult.issues);
  const policy = policyResult.policy;
  const router = new Router(policy);

  const seenKeys = new Set<string>();
  const changes: ChangeView[] = repo.changes.map((c) => {
    const tasks: TaskView[] = c.tasks.map((t) => {
      seenKeys.add(t.key);
      return { ...t, routing: router.route(t, c, decisions.overrides.get(t.key)?.tier) };
    });
    const status = deriveStatus(c, tasks.map((t) => t.routing), policy, decisions.reviewed);
    return { ...c, tasks, status, done: c.tasks.filter((t) => t.done).length, total: c.tasks.length };
  });

  const orphans: Project['orphans'] = [];
  for (const [taskKey, o] of decisions.overrides) {
    if (!seenKeys.has(taskKey)) orphans.push({ taskKey, tier: o.tier, problem: 'task no longer exists (text edited or removed)' });
    else if (!Object.hasOwn(policy.tiers, o.tier)) orphans.push({ taskKey, tier: o.tier, problem: `tier "${o.tier}" is not in the policy` });
  }

  return {
    root: repo.root,
    policy,
    policySource: policyResult.source,
    policyIssues: policyResult.issues,
    changes,
    queue: buildQueue(changes, policy),
    orphans,
    warnings: [...repo.warnings, ...decisions.warnings],
    decisions,
  };
}

/** Find a task by full key, unique key prefix, or "change-id#1.2". */
export function findTask(project: Project, ref: string): TaskView | undefined {
  const hash = ref.lastIndexOf('#');
  if (hash > 0 && /^\d+(\.\d+)*$/.test(ref.slice(hash + 1))) {
    const changeId = ref.slice(0, hash);
    const number = ref.slice(hash + 1);
    const c = project.changes.find((x) => x.id === changeId && !x.archived);
    return c?.tasks.find((t) => t.number === number);
  }
  const all = project.changes.flatMap((c) => c.tasks);
  const exact = all.find((t) => t.key === ref);
  if (exact) return exact;
  const prefixed = all.filter((t) => t.key.startsWith(ref));
  return prefixed.length === 1 ? prefixed[0] : undefined;
}
