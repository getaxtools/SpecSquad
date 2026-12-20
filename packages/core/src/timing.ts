/**
 * When work started and finished, from SpecSquad's own records.
 *
 * Nothing in OpenSpec records a time: a tick in `tasks.md` is a boolean, and
 * the only date in the format is the `YYYY-MM-DD-` prefix on an archived
 * folder. So every span here comes from `.specsquad/decisions.jsonl`, which
 * SpecSquad writes, or from an archive folder's validated date.
 *
 * Nothing is invented. A task with no records has no span, and a start with no
 * completion is reported as started with no end — never as a task that took no
 * time.
 */
import type { DecisionRecord } from './decisions/store.js';

/** One task's timing, as far as the records go. */
export interface TaskSpan {
  taskKey: string;
  /** ISO time of the first run record. */
  startedAt: string;
  /** ISO time of the matching completion, absent while a run is unfinished. */
  endedAt?: string;
  /** Milliseconds from start to end, absent until both exist. */
  durationMs?: number;
  /** The outcome the completion carried. */
  outcome?: 'pass' | 'fail';
}

/** A change's span, derived from its tasks' records. */
export interface ChangeSpan {
  changeId: string;
  /** Earliest task start, absent when no task of this change was ever run. */
  startedAt?: string;
  /** Latest task completion, absent while any is unfinished or none exists. */
  endedAt?: string;
  durationMs?: number;
  /** Tasks with at least a start. */
  started: number;
  /** Tasks with a start and a completion. */
  completed: number;
  /**
   * True when the finish came from an archive folder's date rather than from a
   * record, so the view can say the start is not recorded rather than drawing a
   * bar from nowhere.
   */
  finishFromArchive?: boolean;
}

/** Is this an ISO timestamp this code will do arithmetic on? */
function msOf(ts: string): number | undefined {
  // Bounded: a record's `ts` is capped at 40 characters by the schema, but a
  // committed log is editable by anyone, so the value is still checked here.
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * Fold run and completion records into one span per task.
 *
 * Records are matched on `runId`. A completion naming no run, or a run already
 * completed, is ignored: the log is append-only and committed text anyone can
 * edit, so a second completion must not overwrite the first or move an end
 * backwards.
 *
 * A negative duration is refused rather than shown. Two machines' clocks
 * disagree, and a completion stamped before its start would otherwise render as
 * a task that finished before it began.
 */
export function taskSpans(records: readonly DecisionRecord[]): Map<string, TaskSpan> {
  const byRun = new Map<string, { taskKey: string; ts: string; ms: number }>();
  const spans = new Map<string, TaskSpan>();

  for (const r of records) {
    if (r.kind !== 'run' || !r.runId || !r.taskKey) continue;
    const ms = msOf(r.ts);
    if (ms === undefined) continue;
    // First run of a task wins as its start: a retried task started when it
    // first started, and a later run must not move the beginning forwards.
    if (!byRun.has(r.runId)) byRun.set(r.runId, { taskKey: r.taskKey, ts: r.ts, ms });
    const existing = spans.get(r.taskKey);
    if (!existing || r.ts < existing.startedAt) spans.set(r.taskKey, { ...(existing ?? {}), taskKey: r.taskKey, startedAt: r.ts });
  }

  for (const r of records) {
    if (r.kind !== 'completed' || !r.runId) continue;
    const run = byRun.get(r.runId);
    if (!run) continue; // a completion for a run nobody recorded
    const span = spans.get(run.taskKey);
    if (!span || span.endedAt !== undefined) continue; // already finished
    const ms = msOf(r.ts);
    if (ms === undefined) continue;
    const start = msOf(span.startedAt);
    if (start === undefined || ms < start) continue; // clocks disagree; show no duration
    span.endedAt = r.ts;
    span.durationMs = ms - start;
    if (r.outcome) span.outcome = r.outcome;
  }
  return spans;
}

/**
 * One change's span, from its tasks' spans: earliest start to latest end.
 *
 * `endedAt` is set only when every started task has finished. A change with one
 * task still running has not ended, and reporting the latest completion as its
 * end would say it finished while work is in flight.
 */
export function changeSpan(changeId: string, taskKeys: readonly string[], spans: ReadonlyMap<string, TaskSpan>): ChangeSpan {
  const out: ChangeSpan = { changeId, started: 0, completed: 0 };
  let earliest: string | undefined;
  let latest: string | undefined;
  for (const key of taskKeys) {
    const s = spans.get(key);
    if (!s) continue;
    out.started++;
    if (!earliest || s.startedAt < earliest) earliest = s.startedAt;
    if (s.endedAt) {
      out.completed++;
      if (!latest || s.endedAt > latest) latest = s.endedAt;
    }
  }
  if (earliest) out.startedAt = earliest;
  if (latest && out.completed === out.started && out.started > 0) {
    out.endedAt = latest;
    const a = msOf(earliest!);
    const b = msOf(latest);
    if (a !== undefined && b !== undefined && b >= a) out.durationMs = b - a;
  }
  return out;
}

/**
 * A change's span, falling back to its archive folder's date for the finish.
 *
 * `archivedAt` is a date, not a time, and only a validated one reaches here
 * (`isRealArchiveDate`). It is taken as the end of that day in UTC, which is the
 * most that a date can honestly say — and `finishFromArchive` is set so the view
 * says the start is not recorded rather than implying a measured span (2.2).
 */
export function changeSpanWithArchive(
  changeId: string,
  taskKeys: readonly string[],
  spans: ReadonlyMap<string, TaskSpan>,
  archivedAt?: string,
): ChangeSpan {
  const span = changeSpan(changeId, taskKeys, spans);
  if (span.endedAt || !archivedAt) return span;
  // End of the archived day: a date cannot say when in the day it happened, and
  // the start of the day would place the finish before work that day.
  span.endedAt = `${archivedAt}T23:59:59.999Z`;
  span.finishFromArchive = true;
  // No duration: without a recorded start there is nothing to measure from, and
  // measuring from the archive date to itself would read as zero time taken.
  delete span.durationMs;
  return span;
}

/** True when a repo has recorded no timing at all, so a view draws no bars (4.3). */
export function hasAnyTiming(spans: ReadonlyMap<string, TaskSpan>): boolean {
  return spans.size > 0;
}
