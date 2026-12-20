/**
 * Bar geometry for the timeline: percentages the webview can draw without
 * arithmetic of its own.
 *
 * Its own file, not model.ts, because the webview bundles for the browser and
 * model.ts imports core, which is Node-only. Everything here is pure data.
 *
 * Rule R17: core computes the numbers and guarantees them finite and within
 * 0-100, because `style.width = 'NaN%'` is silently discarded by CSS — a wrong
 * answer that looks like a confident one — and a width over 100 overflows its
 * track. The webview asserts the guarantee rather than trusting it.
 */

/** One bar on the timeline: where it starts and how wide, both as percentages. */
export interface Bar {
  offsetPct: number;
  widthPct: number;
}

/**
 * The extent of several spans: earliest start, and latest end only when every
 * one of them has ended.
 *
 * Compared by instant, never as strings: the decisions log is a committed file,
 * and a hand-edited `2026-03-01T10:00:00+05:00` sorts after
 * `2026-03-01T06:00:00Z` as text while naming an earlier moment.
 *
 * `endedAt` requires every span to have one, because a group has not finished
 * while any part of it is still running.
 */
export function mergeSpans(spans: readonly { startedAt?: string; endedAt?: string }[]): { startedAt?: string; endedAt?: string } | undefined {
  let from: { ts: string; ms: number } | undefined;
  let to: { ts: string; ms: number } | undefined;
  let withStart = 0;
  let withEnd = 0;
  for (const s of spans) {
    if (s.startedAt !== undefined) {
      const ms = Date.parse(s.startedAt);
      if (!Number.isNaN(ms)) {
        withStart++;
        if (!from || ms < from.ms) from = { ts: s.startedAt, ms };
      }
    }
    if (s.endedAt !== undefined) {
      const ms = Date.parse(s.endedAt);
      if (!Number.isNaN(ms)) {
        withEnd++;
        if (!to || ms > to.ms) to = { ts: s.endedAt, ms };
      }
    }
  }
  if (!from) return undefined;
  const out: { startedAt?: string; endedAt?: string } = { startedAt: from.ts };
  // Every span that started must also have ended, or the group is still open.
  if (to && withEnd === withStart && withEnd === spans.length) out.endedAt = to.ts;
  return out;
}

/** A row of the timeline: a change, a story or a task, with or without a bar. */
export interface TimelineRow {
  kind: 'epic' | 'story' | 'task';
  /** Indentation depth, 0 for a change. */
  depth: number;
  label: string;
  /** Absent when nothing was recorded, which is the ordinary case. */
  bar?: Bar;
  /** ISO start, for the row's own text. */
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  /** The end came from an archive folder's date, so it is a day and not a time. */
  finishFromArchive?: boolean;
  /** Nothing was recorded for this row: it is listed, not drawn (4.4). */
  unrecorded: boolean;
}

/** The window every bar is measured against. */
export interface TimelineScale {
  fromMs: number;
  toMs: number;
}

/**
 * The earliest start and latest end across every span, or undefined when
 * nothing was recorded.
 *
 * A single instant gives a zero-width window, which would divide by zero, so it
 * is widened to one minute: a lone recorded moment draws as a short bar rather
 * than as nothing.
 */
export function timelineScale(spans: readonly { startedAt?: string; endedAt?: string }[]): TimelineScale | undefined {
  let from = Number.POSITIVE_INFINITY;
  let to = Number.NEGATIVE_INFINITY;
  for (const s of spans) {
    for (const ts of [s.startedAt, s.endedAt]) {
      if (ts === undefined) continue;
      const ms = Date.parse(ts);
      if (Number.isNaN(ms)) continue;
      if (ms < from) from = ms;
      if (ms > to) to = ms;
    }
  }
  if (!Number.isFinite(from) || !Number.isFinite(to)) return undefined;
  // A window of zero would divide by zero below.
  if (to <= from) return { fromMs: from, toMs: from + 60_000 };
  return { fromMs: from, toMs: to };
}

/**
 * A bar for one span, or undefined when it cannot be drawn honestly.
 *
 * Undefined is returned for a span with no start, a span with no end, and any
 * value that is not a time: each of those is work whose extent is not known, and
 * a bar is a claim about extent. The row is still listed, as unrecorded (4.4).
 */
export function toBar(span: { startedAt?: string; endedAt?: string }, scale: TimelineScale): Bar | undefined {
  if (span.startedAt === undefined || span.endedAt === undefined) return undefined;
  const start = Date.parse(span.startedAt);
  const end = Date.parse(span.endedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return undefined;
  const total = scale.toMs - scale.fromMs;
  if (!(total > 0)) return undefined;
  const offsetPct = clamp(((start - scale.fromMs) / total) * 100);
  // Clamped against what is left of the track, so offset + width never exceeds
  // 100 and a bar cannot run past its own row.
  const widthPct = clamp(((end - start) / total) * 100, 100 - offsetPct);
  if (!Number.isFinite(offsetPct) || !Number.isFinite(widthPct)) return undefined;
  return { offsetPct, widthPct };
}

function clamp(n: number, max = 100): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(Math.max(n, 0), max);
}

/** Does this geometry meet R17's guarantee? The webview asserts it before drawing. */
export function isDrawable(bar: Bar): boolean {
  const { offsetPct: o, widthPct: w } = bar;
  return Number.isFinite(o) && Number.isFinite(w) && o >= 0 && w >= 0 && o + w <= 100 + 1e-9;
}

/**
 * A duration in words.
 *
 * Returns undefined rather than a formatted zero for anything that is not a
 * real duration, so a caller cannot print "0s" for work nobody measured.
 */
export function formatDuration(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h < 24) return rem ? `${h}h ${rem}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const hRem = h % 24;
  return hRem ? `${d}d ${hRem}h` : `${d}d`;
}

/**
 * A timestamp as a date and time, or a date alone when that is all it is.
 *
 * `dayOnly` is for an end that came from an archive folder: a date has no time
 * of day, and printing one would invent precision this change promises not to
 * invent (R16).
 */
export function formatWhen(ts: string | undefined, dayOnly = false): string | undefined {
  if (ts === undefined) return undefined;
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) return undefined;
  const iso = new Date(ms).toISOString();
  // `toISOString()` is 24 characters for every year it can write with four
  // digits, and 27 for an extended year such as +275760. Slicing at fixed
  // offsets would land mid-field and render `+275760-09 13T00` as a date, so
  // such a value is refused rather than mangled. (The decisions schema also
  // rejects it on the way in; this is the second gate, since the function is
  // exported and takes any string.)
  if (iso.length !== 24) return undefined;
  return dayOnly ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}
