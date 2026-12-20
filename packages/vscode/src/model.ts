/**
 * Pure, serialisable view model shared by the extension host and the webview.
 * No vscode imports here, so it can be unit-tested with vitest.
 */
import { cleanName, taskRef, type ChangeStatus, type Project } from '@specsquad/core';
import { countAllFinished, toFinished, type FinishedGroup } from './finished.js';
import { vocabulary, type VocabularyName } from './vocabulary.js';
export { toStories, type StoryModel } from './stories.js';
export { countAllFinished, countFinished, MAX_FINISHED_SENT, toFinished, type FinishedCard, type FinishedGroup } from './finished.js';

export const COLUMNS: { status: ChangeStatus; label: string }[] = [
  { status: 'proposed', label: 'Proposed' },
  { status: 'ready', label: 'Ready' },
  { status: 'in_progress', label: 'In progress' },
  { status: 'review', label: 'Review' },
  { status: 'done', label: 'Done' },
  { status: 'archived', label: 'Archived' },
];

export const MAX_ARCHIVED_CARDS = 20;

export type FileKind = 'proposal' | 'design' | 'tasks' | 'spec';

export interface FileLink {
  kind: FileKind;
  label: string;
  capability?: string;
}

export interface TaskModel {
  key: string;
  ref: string;
  number: string;
  section: string;
  text: string;
  done: boolean;
  line: number;
  tier: string;
  model: string;
  effort: string;
  source: string;
  reason: string;
  next: boolean;
  /** Who pinned the tier, when source is override. */
  overriddenBy?: string;
  overriddenAt?: string;
}

export interface CardModel {
  /** Unique per board: the change folder. */
  dir: string;
  id: string;
  status: ChangeStatus;
  done: number;
  total: number;
  tags: string[];
  archivedAt?: string;
  tierCounts: Record<string, number>;
  files: FileLink[];
  /** Only filled for cards the webview has expanded (keeps postMessage small on big repos). */
  tasks: TaskModel[];
  tasksLoaded: boolean;
}

export interface TierInfo {
  name: string;
  model: string;
  effort: string;
  description?: string;
}

/**
 * Headline numbers for the dashboard.
 *
 * `activeChanges`, `inProgress` and `inReview` count work still in flight and
 * leave archived changes out, as they always have: those three answer "what is
 * being worked on", and an archived change is not. Finished work is counted
 * separately in `finishedChanges` rather than folded in, so neither number has
 * to mean two things.
 */
export interface Summary {
  activeChanges: number;
  inProgress: number;
  inReview: number;
  openTasks: number;
  doneTasks: number;
  totalTasks: number;
  /**
   * Changes that are done or archived. Counted so finished work appears in the
   * totals at all; it used to be left out of every number on the dashboard.
   */
  finishedChanges: number;
  /** How many of `finishedChanges` sit in `changes/archive/`. */
  archivedChanges: number;
  /** Tasks in finished changes, which `totalTasks` leaves out. */
  finishedTasks: number;
  /** Open tasks per tier. */
  byTier: Record<string, number>;
}

export interface BoardModel {
  /** 'no-openspec': the workspace has no openspec/ folder, so there is nothing to show yet. */
  state: 'ok' | 'no-openspec';
  /** Workspace folder name. */
  project: string;
  columns: { status: ChangeStatus; label: string; cards: CardModel[]; hidden: number }[];
  tiers: string[];
  tierInfo: TierInfo[];
  summary: Summary;
  next?: { ref: string; text: string; tier: string; model: string; effort: string; reason: string; queueReason: string; changeId: string; dir?: string; line: number };
  policySource: 'file' | 'builtin';
  warnings: string[];
  error?: string;
  /** Some requested cards were left without tasks because of `maxTasks`. */
  truncated?: boolean;
  /**
   * Full path of the plan folder when it is outside the open workspace, for the
   * board to show. Only `project` (the folder's name) is sent otherwise: a name
   * alone cannot tell a user which repo's plan they are looking at once the plan
   * can come from anywhere.
   */
  externalRoot?: string;
  /**
   * Finished work, grouped by when it finished, newest first.
   *
   * Built from every change, not from the archived column: that column is
   * capped at `MAX_ARCHIVED_CARDS` to keep the board narrow, and the Finished
   * view is the only place archived work can be read, so capping it there
   * would hide work with nowhere left to see it.
   */
  finished: FinishedGroup[];
  /**
   * How many changes are finished in all, which may exceed what `finished`
   * holds: that list is capped at `MAX_FINISHED_SENT`. The view prints the
   * difference rather than showing a short list as though it were everything.
   */
  finishedTotal: number;
  /**
   * Which words the board uses. A name, not the table: the webview resolves it,
   * so an unknown value falls back there too rather than arriving half-built.
   */
  vocabulary: VocabularyName;
  /**
   * Keys of tasks a run record names: the only per-task evidence that work
   * began, because `tasks.md` records that a task is done and never that it
   * started. Empty in a repo that has sent nothing to a model.
   */
  startedKeys: string[];
  updatedAt: string;
}

export { taskRef };

export interface BoardOptions {
  /** Change dirs whose tasks are sent. Omit to send every card's tasks. */
  expanded?: ReadonlySet<string>;
  /** Most tasks to send in total; whole cards past the limit are sent without tasks. */
  maxTasks?: number;
  /** Set only for a plan folder outside the workspace; see `BoardModel.externalRoot`. */
  externalRoot?: string;
  /** The `specsquad.vocabulary` setting. Unknown values fall back to OpenSpec's words. */
  vocabulary?: string;
}

/**
 * How much of a path the board shows: long enough for any ordinary plan folder,
 * bounded so a deliberately deep one cannot crowd out the rest of the header.
 * The host refuses a path with invisible or direction characters outright
 * (`hasHiddenChars`), so nothing is stripped here — a displayed path always
 * matches the folder being used.
 */
const MAX_ROOT_SHOWN = 120;

/** Tasks the Tasks view loads at once, to keep messages and the page small on very large repos. */
export const MAX_TASKS_SENT = 5000;

/**
 * Tasks a run record names. Bounded: the log is append-only and a long-running
 * repo accumulates records, but the set is keyed so repeats cost nothing.
 */
function startedTaskKeys(project: Project): string[] {
  const keys = new Set<string>();
  for (const r of project.decisions.records) {
    if (r.kind === 'run' && r.taskKey) keys.add(r.taskKey);
  }
  // Capped like every other array on the model: the log is append-only, and
  // the webview only tests membership for tasks it is already showing.
  return [...keys].slice(0, MAX_TASKS_SENT);
}

const emptySummary = (): Summary => ({ activeChanges: 0, inProgress: 0, inReview: 0, openTasks: 0, doneTasks: 0, totalTasks: 0, finishedChanges: 0, archivedChanges: 0, finishedTasks: 0, byTier: {} });

function emptyModel(state: BoardModel['state'], projectName: string, error?: Error): BoardModel {
  return {
    state,
    project: projectName,
    columns: COLUMNS.map((c) => ({ ...c, cards: [], hidden: 0 })),
    tiers: [],
    tierInfo: [],
    summary: emptySummary(),
    policySource: 'builtin',
    warnings: [],
    finished: [],
    finishedTotal: 0,
    vocabulary: 'openspec',
    startedKeys: [],
    updatedAt: new Date().toISOString(),
    ...(error ? { error: error.message } : {}),
  };
}

/** Model for a workspace without an openspec/ folder: the dashboard shows how to get started. */
export function noOpenSpecModel(projectName = ''): BoardModel {
  return emptyModel('no-openspec', projectName);
}

const baseName = (root: string) => root.split(/[\\/]/).filter(Boolean).pop() ?? '';

export function toBoardModel(project: Project | undefined, error?: Error, opts: BoardOptions = {}): BoardModel {
  const updatedAt = new Date().toISOString();
  const external = opts.externalRoot ? { externalRoot: [...opts.externalRoot].slice(0, MAX_ROOT_SHOWN).join('') } : {};
  if (!project) return { ...emptyModel('ok', '', error), ...external };
  const nextKeys = new Set(project.queue.map((q) => q.task.key));
  let sent = 0;
  let truncated = false;
  const cards = project.changes.map((c): CardModel => {
    const files: FileLink[] = [];
    if (c.hasProposal) files.push({ kind: 'proposal', label: 'proposal' });
    if (c.hasDesign) files.push({ kind: 'design', label: 'design' });
    if (c.total) files.push({ kind: 'tasks', label: 'tasks' });
    for (const cap of [...new Set(c.deltas.map((d) => d.capability))]) files.push({ kind: 'spec', label: `spec: ${cap}`, capability: cap });
    const tierCounts: Record<string, number> = {};
    let loaded = !opts.expanded || opts.expanded.has(c.dir);
    if (loaded && opts.maxTasks !== undefined && sent + c.tasks.length > opts.maxTasks) {
      loaded = false;
      truncated = true;
    }
    if (loaded) sent += c.tasks.length;
    for (const t of c.tasks) if (!t.done) tierCounts[t.routing.tier] = (tierCounts[t.routing.tier] ?? 0) + 1;
    const tasks = !loaded ? [] : c.tasks.map((t): TaskModel => {
      const tm: TaskModel = {
        key: t.key,
        ref: taskRef(c.id, t.number, t.key),
        number: t.number,
        section: t.section,
        text: t.text,
        done: t.done,
        line: t.line,
        tier: t.routing.tier,
        model: t.routing.model,
        effort: t.routing.effort,
        source: t.routing.source,
        reason: t.routing.reason,
        next: nextKeys.has(t.key),
      };
      const o = t.routing.source === 'override' ? project.decisions.overrides.get(t.key) : undefined;
      if (o) {
        // decisions.jsonl is committed text anyone can edit: strip characters that could disguise the name.
        tm.overriddenBy = cleanName(o.by);
        tm.overriddenAt = o.ts;
      }
      return tm;
    });
    const card: CardModel = { dir: c.dir, id: c.id, status: c.status, done: c.done, total: c.total, tags: c.tags, tierCounts, files, tasks, tasksLoaded: loaded };
    if (c.archivedAt) card.archivedAt = c.archivedAt;
    return card;
  });

  const columns = COLUMNS.map((col) => {
    let colCards = cards.filter((c) => c.status === col.status);
    let hidden = 0;
    if (col.status === 'archived') {
      colCards.sort((a, b) => (b.archivedAt ?? '').localeCompare(a.archivedAt ?? '') || a.id.localeCompare(b.id));
      hidden = Math.max(0, colCards.length - MAX_ARCHIVED_CARDS);
      colCards = colCards.slice(0, MAX_ARCHIVED_CARDS);
    }
    return { ...col, cards: colCards, hidden };
  });

  const summary = emptySummary();
  for (const card of cards) {
    if (card.status === 'archived' || card.status === 'done') {
      summary.finishedChanges++;
      if (card.status === 'archived') summary.archivedChanges++;
      summary.finishedTasks += card.total;
    }
    // Archived changes stay out of every in-flight number, as before, and a
    // `done` change keeps counting in all of them. Both are deliberate: task
    // 2.2 asks that "in progress" and "in review" keep meaning what they mean
    // today, and dropping a `done` change from `doneTasks`/`totalTasks` would
    // make the Done percentage fall at the moment a change completes.
    if (card.status === 'archived') continue;
    summary.activeChanges++;
    if (card.status === 'in_progress') summary.inProgress++;
    if (card.status === 'review') summary.inReview++;
    summary.doneTasks += card.done;
    summary.totalTasks += card.total;
    for (const [tier, n] of Object.entries(card.tierCounts)) {
      summary.byTier[tier] = (summary.byTier[tier] ?? 0) + n;
      summary.openTasks += n;
    }
  }

  const head = project.queue[0];
  const model: BoardModel = {
    state: 'ok',
    project: baseName(project.root),
    vocabulary: vocabulary(opts.vocabulary).id,
    finished: toFinished(cards),
    finishedTotal: countAllFinished(cards),
    startedKeys: startedTaskKeys(project),
    columns,
    tiers: Object.keys(project.policy.tiers),
    tierInfo: Object.entries(project.policy.tiers).map(([name, t]) => ({ name, model: t.model, effort: t.effort, ...(t.description ? { description: t.description } : {}) })),
    summary,
    policySource: project.policySource,
    warnings: [
      ...project.policyIssues.filter((i) => i.severity === 'warning').map((i) => `routing.yaml ${i.path}: ${i.message}`),
      ...project.orphans.map((o) => `override ${o.taskKey} -> ${o.tier}: ${o.problem}`),
      ...project.warnings.map((w) => `${w.file}${w.line ? `:${w.line}` : ''}: ${w.message}`),
    ],
    updatedAt,
    ...external,
  };
  if (head) {
    model.next = {
      ref: taskRef(head.changeId, head.task.number, head.task.key),
      text: head.task.text,
      tier: head.task.routing.tier,
      model: head.task.routing.model,
      effort: head.task.routing.effort,
      reason: head.task.routing.reason,
      queueReason: head.reason,
      changeId: head.changeId,
      line: head.task.line,
    };
    const dir = project.changes.find((c) => c.id === head.changeId && !c.archived)?.dir;
    if (dir) model.next.dir = dir;
  }
  if (error) model.error = error.message;
  if (truncated) model.truncated = true;
  return model;
}
