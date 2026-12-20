import { readDecisions, type DecisionsState } from './decisions/store.js';
import { Router, type Routing } from './engine/route.js';
import { assertRealRoot } from './fs/safeWrite.js';
import { loadRepo } from './openspec/repo.js';
import { loadPolicy, type PolicyIssue, type PolicyResult } from './policy/load.js';
import type { Policy } from './policy/schema.js';
import type { Capability, Change, ChangeStatus, OpenSpecRepo, ParseWarning, Task } from './types.js';
import { changeSpanWithArchive, taskSpans, type ChangeSpan, type TaskSpan } from './timing.js';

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
  /**
   * Capabilities under `openspec/specs/`: what the system already requires, as
   * opposed to what the open changes propose. Empty in a repo whose specs all
   * still live in open changes, which is an ordinary state.
   */
  capabilities: Capability[];
  /**
   * When each task started and finished, from SpecSquad's own records. Empty in
   * a repo that has dispatched nothing, which is the ordinary case: a tick in
   * `tasks.md` records that a task is done and never when.
   */
  taskSpans: Map<string, TaskSpan>;
  /** One span per change, derived from its tasks' records and its archive date. */
  changeSpans: ChangeSpan[];
  queue: QueueEntry[];
  recent: RecentItem[];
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

export interface RecentItem {
  kind: 'archived' | 'run' | 'review' | 'completed';
  /** ISO timestamp or YYYY-MM-DD. */
  ts: string;
  changeId: string;
  taskKey?: string;
  title: string;
  tier?: string;
  detail?: string;
}

/** Archived changes plus run/review records, newest first. */
export function buildRecent(changes: ChangeView[], decisions: DecisionsState, limit = 50): RecentItem[] {
  const taskText = new Map<string, string>();
  for (const c of changes) for (const t of c.tasks) taskText.set(t.key, `${c.id}#${t.number || '?'} ${t.text}`);
  const items: RecentItem[] = [];
  for (const c of changes) {
    if (c.archived && c.archivedAt) items.push({ kind: 'archived', ts: c.archivedAt, changeId: c.id, title: `Archived ${c.id}`, detail: `${c.done}/${c.total} tasks` });
  }
  for (const r of decisions.records) {
    if (r.kind === 'run' && r.taskKey && r.changeId) {
      const item: RecentItem = { kind: 'run', ts: r.ts, changeId: r.changeId, taskKey: r.taskKey, title: taskText.get(r.taskKey) ?? r.taskKey, detail: `ran by ${r.by}` };
      if (r.tier) item.tier = r.tier;
      items.push(item);
    } else if (r.kind === 'review' && r.changeId) {
      items.push({ kind: 'review', ts: r.ts, changeId: r.changeId, title: `Review ${r.outcome ?? 'pass'}: ${r.changeId}`, detail: `by ${r.by}` });
    }
  }
  items.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  return items.slice(0, limit);
}

export interface ProjectInputs {
  repo: OpenSpecRepo;
  policyResult: PolicyResult;
  decisions: DecisionsState;
}

/**
 * Load repo + policy + decisions and compute everything the board and CLI show.
 *
 * The root is checked here, not only where files are written: every host takes
 * it from outside (`--cwd`, `SPECSQUAD_ROOT`, a setting, a folder picker), and
 * until this check the read path accepted shapes the write path refuses, so a
 * dashboard could load from `\\?\C:\...` and then fail on its first write. The
 * readers all get the resolved root, so reads and writes name one folder.
 */
export async function loadProject(root: string): Promise<Project> {
  const real = await assertRealRoot(root);
  const [repo, policyResult, decisions] = await Promise.all([loadRepo(real), loadPolicy(real), readDecisions(real)]);
  return buildProject({ repo, policyResult, decisions });
}

/** Pure: compute the project view from already-loaded inputs. */
export function buildProject({ repo, policyResult, decisions }: ProjectInputs): Project {
  if (!policyResult.policy) throw new PolicyError(policyResult.issues);
  const policy = policyResult.policy;
  const router = new Router(policy);
  const spans = taskSpans(decisions.records);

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
    capabilities: repo.capabilities,
    taskSpans: spans,
    changeSpans: changes.map((c) => changeSpanWithArchive(c.id, c.tasks.map((t) => t.key), spans, c.archivedAt)),
    queue: buildQueue(changes, policy),
    recent: buildRecent(changes, decisions),
    orphans,
    warnings: [...repo.warnings, ...decisions.warnings],
    decisions,
  };
}

/** Display/lookup reference for a task: "change-id#1.2" when numbered, else its key. */
export function taskRef(changeId: string, number: string, key: string): string {
  return number ? `${changeId}#${number}` : key;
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

/** Flat task + routing shape shared by the CLI's --json output and the MCP server. */
export function taskSummary(t: TaskView) {
  const { routing, ...task } = t;
  return {
    ...task,
    tier: routing.tier,
    model: routing.model,
    effort: routing.effort,
    source: routing.source,
    reason: routing.reason,
    agent: `specsquad-${routing.tier}`,
  };
}
