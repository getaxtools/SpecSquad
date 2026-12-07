/**
 * Pure, serialisable view model shared by the extension host and the webview.
 * No vscode imports here, so it can be unit-tested with vitest.
 */
import { taskRef, type ChangeStatus, type Project } from '@specsquad/core';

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

export interface BoardModel {
  columns: { status: ChangeStatus; label: string; cards: CardModel[]; hidden: number }[];
  tiers: string[];
  next?: { ref: string; text: string; tier: string; model: string; effort: string; reason: string; queueReason: string };
  policySource: 'file' | 'builtin';
  warnings: string[];
  error?: string;
  updatedAt: string;
}

export { taskRef };

export interface BoardOptions {
  /** Change dirs whose tasks are sent. Omit to send every card's tasks. */
  expanded?: ReadonlySet<string>;
}

export function toBoardModel(project: Project | undefined, error?: Error, opts: BoardOptions = {}): BoardModel {
  const updatedAt = new Date().toISOString();
  if (!project) {
    return { columns: COLUMNS.map((c) => ({ ...c, cards: [], hidden: 0 })), tiers: [], policySource: 'builtin', warnings: [], updatedAt, ...(error ? { error: error.message } : {}) };
  }
  const nextKeys = new Set(project.queue.map((q) => q.task.key));
  const cards = project.changes.map((c): CardModel => {
    const files: FileLink[] = [];
    if (c.hasProposal) files.push({ kind: 'proposal', label: 'proposal' });
    if (c.hasDesign) files.push({ kind: 'design', label: 'design' });
    if (c.total) files.push({ kind: 'tasks', label: 'tasks' });
    for (const cap of [...new Set(c.deltas.map((d) => d.capability))]) files.push({ kind: 'spec', label: `spec: ${cap}`, capability: cap });
    const tierCounts: Record<string, number> = {};
    const loaded = !opts.expanded || opts.expanded.has(c.dir);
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
        tm.overriddenBy = o.by;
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

  const head = project.queue[0];
  const model: BoardModel = {
    columns,
    tiers: Object.keys(project.policy.tiers),
    policySource: project.policySource,
    warnings: [
      ...project.policyIssues.filter((i) => i.severity === 'warning').map((i) => `routing.yaml ${i.path}: ${i.message}`),
      ...project.orphans.map((o) => `override ${o.taskKey} -> ${o.tier}: ${o.problem}`),
      ...project.warnings.map((w) => `${w.file}${w.line ? `:${w.line}` : ''}: ${w.message}`),
    ],
    updatedAt,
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
    };
  }
  if (error) model.error = error.message;
  return model;
}
