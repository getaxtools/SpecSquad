/**
 * Pure, serialisable view model shared by the extension host and the webview.
 * No vscode imports here, so it can be unit-tested with vitest.
 */
import { cleanName, taskRef, type ChangeStatus, type Project } from '@specsquad/core';
import { countAllFinished, toFinished, type FinishedGroup } from './finished.js';
import { vocabulary, type VocabularyName } from './vocabulary.js';
export { toStories, type StoryModel } from './stories.js';
export { countAllFinished, countFinished, MAX_FINISHED_SENT, toFinished, type FinishedCard, type FinishedGroup } from './finished.js';
export { formatDuration, formatWhen, isDrawable, mergeSpans, timelineScale, toBar, type Bar, type TimelineScale } from './timeline.js';

export const COLUMNS: { status: ChangeStatus; label: string }[] = [
  { status: 'proposed', label: 'Proposed' },
  { status: 'ready', label: 'Ready' },
  { status: 'in_progress', label: 'In progress' },
  { status: 'review', label: 'Review' },
  { status: 'done', label: 'Done' },
  { status: 'archived', label: 'Archived' },
];

export const MAX_ARCHIVED_CARDS = 20;

/**
 * Most requirements sent to the webview across all capabilities (R4).
 *
 * `openspec/specs/` only grows, and the whole model is serialised on every
 * update whichever view is open, so the list is capped and the remainder
 * counted — the same contract as `MAX_TASKS_SENT`.
 */
export const MAX_REQUIREMENTS_SENT = 2000;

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
  /** When this task ran, as far as the records go. Absent when nothing was recorded. */
  span?: SpanModel;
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
  /** When this change started and finished, as far as the records go. */
  span?: SpanModel;
  /** Only filled for cards the webview has expanded (keeps postMessage small on big repos). */
  tasks: TaskModel[];
  tasksLoaded: boolean;
}

/** One requirement of a merged capability, as the webview shows it. */
export interface RequirementModel {
  text: string;
  line: number;
}

/**
 * One capability under `openspec/specs/`, as the webview shows it.
 *
 * `name` and `label` are both carried and never conflated (R6): `label` is what
 * is drawn, `name` is what an `openCapability` message names so the host can
 * find this record again. A cleaned label can name a different folder than the
 * one that was read, so a path is only ever built from `name`, in core.
 */
export interface CapabilityModel {
  name: string;
  label: string;
  requirements: RequirementModel[];
  /** Requirements this capability has beyond what was sent. */
  truncated: number;
  /**
   * True when no `openspec/specs/<name>/spec.md` exists yet and this capability
   * is known only from what an open change proposes. Listed so a brand-new
   * capability is visible in the view that answers what the system does, rather
   * than appearing only once the work is archived.
   */
  proposedOnly?: boolean;
  /** Deltas the open changes propose here, by change (3.3). */
  deltas: { changeId: string; dir: string; kind: string; count: number }[];
}

/**
 * One task's recorded timing, as the webview shows it.
 *
 * Every field is absent when nothing was recorded, which is the ordinary case:
 * a tick in `tasks.md` says a task is done and never when.
 */
export interface SpanModel {
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  outcome?: 'pass' | 'fail';
  /** The end is an archive folder's date, so it is a day and not a time (R16). */
  finishFromArchive?: boolean;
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
   * Capabilities under `openspec/specs/`: what the system requires today, with
   * the deltas the open changes propose for each. Empty in a repo whose specs
   * all still live in open changes, which is an ordinary state (3.4).
   */
  capabilities: CapabilityModel[];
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
  /**
   * True when the repo has recorded no timing at all, so the timeline explains
   * itself rather than drawing an empty chart (4.3).
   */
  anyTiming: boolean;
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

/**
 * Capabilities with the deltas the open changes propose for each (3.3).
 *
 * A `Map`, never an object literal: a capability name comes from a directory
 * name, so `__proto__` is reachable, unlike a tier name which the policy
 * allow-lists (R9).
 *
 * Requirements are capped across all capabilities together, newest first by
 * nothing in particular — order is the parser's, which is the directory order —
 * so a repo past the cap gets whole capabilities, never a half-read one.
 */
function toCapabilityModels(project: Project): CapabilityModel[] {
  const byCapability = new Map<string, CapabilityModel['deltas']>();
  for (const c of project.changes) {
    if (c.archived) continue;
    for (const d of c.deltas) {
      const list = byCapability.get(d.capability);
      const entry = { changeId: c.id, dir: c.dir, kind: d.kind, count: d.count };
      if (list) list.push(entry);
      else byCapability.set(d.capability, [entry]);
    }
  }

  const out: CapabilityModel[] = [];
  let sent = 0;
  const merged = new Set(project.capabilities.map((c) => c.name));
  for (const cap of project.capabilities) {
    // Whole capabilities only: a list cut mid-capability would read as though
    // that capability had fewer requirements than it does.
    const fits = sent + cap.requirements.length <= MAX_REQUIREMENTS_SENT;
    const requirements = fits ? cap.requirements.map((r) => ({ text: r.text, line: r.line })) : [];
    if (fits) sent += cap.requirements.length;
    out.push({
      name: cap.name,
      label: cap.label,
      requirements,
      // What the parser dropped, plus what did not fit in this message.
      truncated: cap.truncated + (fits ? 0 : cap.requirements.length),
      deltas: byCapability.get(cap.name) ?? [],
    });
  }

  // Capabilities an open change proposes that have no merged spec yet. Without
  // these, a brand-new capability is invisible until its change is archived —
  // in the one view meant to say what the system does.
  for (const [name, deltas] of byCapability) {
    if (merged.has(name)) continue;
    out.push({ name, label: cleanName(name, 80) || name.slice(0, 80), requirements: [], truncated: 0, proposedOnly: true, deltas });
  }
  return out;
}

/**
 * A core span as the webview sees it: the same fields, with nothing added.
 *
 * Every optional stays optional. A missing end is a task still running, and
 * filling it in — with `now`, with the start, with anything — would turn "not
 * finished" into a measurement.
 */
function toSpanModel(span: { startedAt?: string; endedAt?: string; durationMs?: number; outcome?: 'pass' | 'fail'; finishFromArchive?: boolean }): SpanModel {
  const out: SpanModel = {};
  if (span.startedAt) out.startedAt = span.startedAt;
  if (span.endedAt) out.endedAt = span.endedAt;
  if (span.durationMs !== undefined) out.durationMs = span.durationMs;
  if (span.outcome) out.outcome = span.outcome;
  if (span.finishFromArchive) out.finishFromArchive = true;
  return out;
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
    capabilities: [],
    vocabulary: 'openspec',
    startedKeys: [],
    anyTiming: false,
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
      const span = project.taskSpans.get(t.key);
      if (span) tm.span = toSpanModel(span);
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
    const cs = project.changeSpans.find((x) => x.changeId === c.id);
    // Only when something was recorded: an empty span object would read as a
    // measured span of nothing rather than as work nobody timed.
    if (cs && (cs.startedAt || cs.endedAt)) card.span = toSpanModel(cs);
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
    capabilities: toCapabilityModels(project),
    startedKeys: startedTaskKeys(project),
    // What the rows can actually show, not what the log holds. A run whose
    // taskKey names a task that no longer exists (its text was edited) still
    // counts in `taskSpans.size`, and trusting that drew a Timeline where every
    // row read "Not recorded" instead of saying nothing has been timed (4.3).
    anyTiming: cards.some((c) => c.span || c.tasks.some((t) => t.span)),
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
