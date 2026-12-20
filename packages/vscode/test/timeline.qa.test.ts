/**
 * QA probes for the Timeline view: the story aggregation, duration rounding at
 * unit boundaries, and when the view decides to draw.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendDecision, loadProject } from '@specsquad/core';
import { toBoardModel } from '../src/model.js';
import { formatDuration, formatWhen, isDrawable, mergeSpans, timelineScale, toBar } from '../src/timeline.js';
import { mkdtempReal } from '@test/tmp';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function repo(): Promise<string> {
  const d = await mkdtempReal('specsquad-tlqa-');
  dirs.push(d);
  await mkdir(path.join(d, 'openspec/changes'), { recursive: true });
  return d;
}
const put = async (root: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};

describe('formatDuration boundaries (item 2)', () => {
  it('rolls over rather than printing 60s or 60 min', () => {
    expect(formatDuration(59_499)).toBe('59s');
    expect(formatDuration(59_500)).toBe('1 min');
    expect(formatDuration(59_999)).toBe('1 min');
    expect(formatDuration(60_000)).toBe('1 min');
    expect(formatDuration(59.5 * 60_000)).toBe('1h');
    expect(formatDuration(3_569_999)).toBe('1h');
    expect(formatDuration(59.4 * 60_000)).toBe('59 min');
    // 23h 59m 31s rounds the minute up to 24h, which must become a day.
    expect(formatDuration(86_371_000)).toBe('1d');
    expect(formatDuration(23.5 * 3_600_000)).toBe('23h 30m');
  });

  it('never prints the unit overflow strings for any value around a boundary', () => {
    for (const base of [60_000, 3_600_000, 86_400_000]) {
      for (let delta = -1500; delta <= 1500; delta += 7) {
        const text = formatDuration(base + delta)!;
        expect(text, String(base + delta)).not.toMatch(/(^|\D)60s|(^|\D)60 min|(^|\D)60m|(^|\D)24h/);
      }
    }
  });

  it('copes with an absurdly large but finite duration', () => {
    expect(formatDuration(Number.MAX_SAFE_INTEGER)).toMatch(/^\d+d( \d+h)?$/);
    expect(formatDuration(0.4)).toBe('0s');
  });
});

describe('mergeSpans, the story row (item 1)', () => {
  it('a single task is its own span, unchanged', () => {
    expect(mergeSpans([{ startedAt: '2026-03-01T09:00:00Z', endedAt: '2026-03-01T10:00:00Z' }])).toEqual({ startedAt: '2026-03-01T09:00:00Z', endedAt: '2026-03-01T10:00:00Z' });
    expect(mergeSpans([{ startedAt: '2026-03-01T09:00:00Z' }])).toEqual({ startedAt: '2026-03-01T09:00:00Z' });
  });

  it('no recorded task gives no span at all', () => {
    expect(mergeSpans([])).toBeUndefined();
    expect(mergeSpans([{}, {}])).toBeUndefined();
  });

  it('mixed offsets are compared as instants', () => {
    const s = mergeSpans([
      { startedAt: '2026-03-01T07:00:00Z', endedAt: '2026-03-01T08:00:00Z' },
      { startedAt: '2026-03-01T10:00:00+05:00', endedAt: '2026-03-01T14:00:00+05:00' }, // 05:00Z .. 09:00Z
    ]);
    expect(s).toEqual({ startedAt: '2026-03-01T10:00:00+05:00', endedAt: '2026-03-01T14:00:00+05:00' });
  });

  it('is still open while any task is running', () => {
    const s = mergeSpans([{ startedAt: '2026-03-01T09:00:00Z', endedAt: '2026-03-01T10:00:00Z' }, { startedAt: '2026-03-01T09:30:00Z' }]);
    expect(s).toEqual({ startedAt: '2026-03-01T09:00:00Z' });
  });

  it('a story with one recorded task and one never run is open (not closed)', () => {
    const s = mergeSpans([{ startedAt: '2026-03-01T09:00:00Z', endedAt: '2026-03-01T10:00:00Z' }, {}]);
    expect(s?.startedAt).toBe('2026-03-01T09:00:00Z');
    expect(s?.endedAt).toBeUndefined();
  });

  it('ignores a start that is not a time', () => {
    expect(mergeSpans([{ startedAt: 'nope', endedAt: 'nope' }])).toBeUndefined();
    expect(mergeSpans([{ startedAt: 'nope' }, { startedAt: '2026-03-01T09:00:00Z', endedAt: '2026-03-01T10:00:00Z' }])?.startedAt).toBe('2026-03-01T09:00:00Z');
  });

  it('a result is always drawable', () => {
    const spans = [
      { startedAt: '2026-03-01T07:00:00Z', endedAt: '2026-03-01T08:00:00Z' },
      { startedAt: '2026-03-01T10:00:00+05:00', endedAt: '2026-03-01T14:00:00+05:00' },
    ];
    const merged = mergeSpans(spans)!;
    const scale = timelineScale([merged, ...spans])!;
    const bar = toBar(merged, scale)!;
    expect(isDrawable(bar)).toBe(true);
    expect(bar.offsetPct).toBe(0);
  });
});

describe('the webview uses the same aggregation as the tests (item 1)', () => {
  const src = readFileSync(fileURLToPath(new URL('../webview/board.ts', import.meta.url)), 'utf8');

  it('does not sort timestamp strings itself', () => {
    const body = src.slice(src.indexOf('function renderTimeline'), src.indexOf('// ---------- Specs view'));
    expect(body).toMatch(/mergeSpans\(/);
    expect(body).not.toMatch(/\.sort\(/);
  });

  it('says the start is not recorded for an archive-only row (spec: "the start reads as not recorded")', () => {
    // A row with only an archive-folder finish shows "Archived <day>" and
    // nothing about the start. The spec scenario "an archived change with no
    // records" requires the start to read as not recorded.
    const body = src.slice(src.indexOf('function timelineRow'), src.indexOf('function renderTimeline'));
    expect(body).toMatch(/start[^'`\n]*not recorded|not recorded[^'`\n]*start/i);
  });

  it('never builds a Date or reads the clock', () => {
    const body = src.slice(src.indexOf('// ---------- Timeline view'), src.indexOf('// ---------- Specs view'));
    expect(body).not.toMatch(/new Date|Date\.now|innerHTML/);
  });
});

/** Append a line exactly as a hand edit to the committed log would, bypassing the schema. */
async function appendRaw(root: string, record: Record<string, unknown>): Promise<void> {
  const p = path.join(root, '.specsquad/decisions.jsonl');
  await mkdir(path.dirname(p), { recursive: true });
  const prev = await readFile(p, 'utf8').catch(() => '');
  await writeFile(p, `${prev}${JSON.stringify(record)}\n`);
}

describe('anyTiming (item 6)', () => {
  it('is true for a repo whose only timing is an archive date, and the card says the finish is from the folder', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/archive/2026-03-04-old/proposal.md', '# old\n');
    await put(d, 'openspec/changes/archive/2026-03-04-old/tasks.md', '## 1. A\n- [x] 1.1 Add auth middleware\n');
    const m = toBoardModel(await loadProject(d));
    expect(m.anyTiming).toBe(true);
    // And such a span has no start, so no bar can be drawn from it.
    const all = m.columns.flatMap((c) => c.cards);
    for (const c of all) if (c.span) expect(toBar(c.span, timelineScale([c.span]) ?? { fromMs: 0, toMs: 1 })).toBeUndefined();
  });

  it('is false for an unarchived change with a done task and nothing recorded', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [x] 1.1 Add auth middleware\n');
    expect(toBoardModel(await loadProject(d)).anyTiming).toBe(false);
  });

  it('is false when the log holds only records that yield no span (completion with no run, bad timestamp)', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n');
    const key = (await loadProject(d)).changes[0]!.tasks[0]!.key;
    await appendDecision(d, { by: 't', kind: 'completed', runId: 'aaaaaaaa', outcome: 'pass' });
    // `appendDecision` now refuses a timestamp that is not the UTC ISO form, so
    // a bad one can only arrive by hand-editing the committed log.
    await expect(
      appendDecision(d, { by: 't', kind: 'run', runId: 'bbbbbbbb', taskKey: key, changeId: 'add-auth', ts: 'not a time' }),
    ).rejects.toThrow();
    await appendRaw(d, { ts: 'not a time', by: 't', kind: 'run', runId: 'bbbbbbbb', taskKey: key, changeId: 'add-auth' });
    expect(toBoardModel(await loadProject(d)).anyTiming).toBe(false);
  });

  it('is false when the only run names a task that no longer exists, since no row can show it', async () => {
    // An orphaned run still counts in taskSpans.size, so anyTiming is true while
    // no card or task carries a span: the Timeline would draw its chart with
    // every row "Not recorded" instead of explaining that nothing is timed.
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n');
    await appendDecision(d, { by: 't', kind: 'run', runId: 'aaaaaaaa', taskKey: 'add-auth:deadbeef00', changeId: 'add-auth', ts: '2026-03-01T09:00:00.000Z' });
    const m = toBoardModel(await loadProject(d));
    const anyOnRows = m.columns.flatMap((c) => c.cards).some((c) => c.span || c.tasks.some((t) => t.span));
    expect(anyOnRows).toBe(false);
    expect(m.anyTiming).toBe(false);
  });
});

describe('formatWhen', () => {
  it('normalises an offset to UTC rather than printing the offset as the wall time', () => {
    expect(formatWhen('2026-03-01T10:00:00+05:00')).toBe('2026-03-01 05:00');
  });
});
