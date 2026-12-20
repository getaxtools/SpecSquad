/**
 * The Timeline view: bar geometry, and the promise that nothing invalid is ever
 * handed to the webview to draw (rule R17 in the change's design.md).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendDecision, loadProject } from '@specsquad/core';
import { noOpenSpecModel, toBoardModel } from '../src/model.js';
import { formatDuration, formatWhen, isDrawable, mergeSpans, timelineScale, toBar, type TimelineScale } from '../src/timeline.js';
import { mkdtempReal } from '@test/tmp';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function repo(): Promise<string> {
  const d = await mkdtempReal('specsquad-tl-');
  dirs.push(d);
  await mkdir(path.join(d, 'openspec/changes'), { recursive: true });
  return d;
}
const put = async (root: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};

const scale: TimelineScale = { fromMs: Date.parse('2026-03-01T00:00:00Z'), toMs: Date.parse('2026-03-02T00:00:00Z') };

describe('timelineScale', () => {
  it('spans the earliest start to the latest end', () => {
    const s = timelineScale([
      { startedAt: '2026-03-01T06:00:00Z', endedAt: '2026-03-01T07:00:00Z' },
      { startedAt: '2026-03-01T05:00:00Z', endedAt: '2026-03-01T09:00:00Z' },
    ]);
    expect(s).toEqual({ fromMs: Date.parse('2026-03-01T05:00:00Z'), toMs: Date.parse('2026-03-01T09:00:00Z') });
  });

  it('is undefined when nothing was recorded', () => {
    expect(timelineScale([])).toBeUndefined();
    expect(timelineScale([{}, {}])).toBeUndefined();
  });

  it('widens a single instant, so it draws as something rather than nothing', () => {
    const s = timelineScale([{ startedAt: '2026-03-01T06:00:00Z', endedAt: '2026-03-01T06:00:00Z' }])!;
    // A zero-width window would divide by zero below.
    expect(s.toMs - s.fromMs).toBe(60_000);
  });

  it('ignores a value that is not a time', () => {
    expect(timelineScale([{ startedAt: 'not a date' }, { endedAt: '' }])).toBeUndefined();
    const s = timelineScale([{ startedAt: 'nope', endedAt: '2026-03-01T06:00:00Z' }])!;
    expect(s.fromMs).toBe(Date.parse('2026-03-01T06:00:00Z'));
  });
});

describe('toBar (R17, 6.8)', () => {
  it('places a bar within the window', () => {
    const bar = toBar({ startedAt: '2026-03-01T06:00:00Z', endedAt: '2026-03-01T12:00:00Z' }, scale)!;
    expect(bar.offsetPct).toBeCloseTo(25, 6);
    expect(bar.widthPct).toBeCloseTo(25, 6);
    expect(isDrawable(bar)).toBe(true);
  });

  it('draws nothing for a span with no end: a bar is a claim about extent', () => {
    expect(toBar({ startedAt: '2026-03-01T06:00:00Z' }, scale)).toBeUndefined();
    expect(toBar({ endedAt: '2026-03-01T06:00:00Z' }, scale)).toBeUndefined();
    expect(toBar({}, scale)).toBeUndefined();
  });

  it('draws nothing for a value that is not a time', () => {
    expect(toBar({ startedAt: 'nope', endedAt: '2026-03-01T06:00:00Z' }, scale)).toBeUndefined();
    expect(toBar({ startedAt: '2026-03-01T06:00:00Z', endedAt: 'nope' }, scale)).toBeUndefined();
  });

  it('draws nothing when the end precedes the start', () => {
    expect(toBar({ startedAt: '2026-03-01T12:00:00Z', endedAt: '2026-03-01T06:00:00Z' }, scale)).toBeUndefined();
  });

  it('never exceeds the track, however far past the window the end is', () => {
    const bar = toBar({ startedAt: '2026-03-01T12:00:00Z', endedAt: '2030-01-01T00:00:00Z' }, scale)!;
    expect(bar.offsetPct + bar.widthPct).toBeLessThanOrEqual(100);
    expect(isDrawable(bar)).toBe(true);
  });

  it('clamps a start before the window to the left edge', () => {
    const bar = toBar({ startedAt: '2020-01-01T00:00:00Z', endedAt: '2026-03-01T06:00:00Z' }, scale)!;
    expect(bar.offsetPct).toBe(0);
    expect(isDrawable(bar)).toBe(true);
  });

  it('refuses a window of no width', () => {
    expect(toBar({ startedAt: '2026-03-01T00:00:00Z', endedAt: '2026-03-01T00:00:00Z' }, { fromMs: 0, toMs: 0 })).toBeUndefined();
  });

  it('every bar it returns is drawable', () => {
    // The whole point of R17: core guarantees the geometry so the webview never
    // writes NaN% to style.width, which CSS discards silently.
    const starts = ['2020-01-01T00:00:00Z', '2026-03-01T00:00:00Z', '2026-03-01T23:59:59Z', '2026-03-02T00:00:00Z'];
    const ends = [...starts, '2030-01-01T00:00:00Z'];
    for (const startedAt of starts) {
      for (const endedAt of ends) {
        const bar = toBar({ startedAt, endedAt }, scale);
        if (bar) expect(isDrawable(bar), `${startedAt} -> ${endedAt}`).toBe(true);
      }
    }
  });
});

describe('isDrawable', () => {
  it('refuses anything that is not finite or in range', () => {
    for (const bar of [
      { offsetPct: NaN, widthPct: 10 },
      { offsetPct: 10, widthPct: NaN },
      { offsetPct: Infinity, widthPct: 0 },
      { offsetPct: -1, widthPct: 10 },
      { offsetPct: 10, widthPct: -1 },
      { offsetPct: 60, widthPct: 60 },
      { offsetPct: 101, widthPct: 0 },
    ]) {
      expect(isDrawable(bar), JSON.stringify(bar)).toBe(false);
    }
  });

  it('accepts a bar that exactly fills the track', () => {
    expect(isDrawable({ offsetPct: 0, widthPct: 100 })).toBe(true);
    expect(isDrawable({ offsetPct: 100, widthPct: 0 })).toBe(true);
  });
});

describe('formatDuration', () => {
  it('reads in the largest sensible unit', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(45_000)).toBe('45s');
    expect(formatDuration(5 * 60_000)).toBe('5 min');
    expect(formatDuration(90 * 60_000)).toBe('1h 30m');
    expect(formatDuration(2 * 60 * 60_000)).toBe('2h');
    expect(formatDuration(26 * 60 * 60_000)).toBe('1d 2h');
    expect(formatDuration(48 * 60 * 60_000)).toBe('2d');
  });

  it('says nothing rather than zero for a duration that is not one', () => {
    // A caller must not be able to print "0s" for work nobody measured.
    expect(formatDuration(undefined)).toBeUndefined();
    expect(formatDuration(NaN)).toBeUndefined();
    expect(formatDuration(-1)).toBeUndefined();
    expect(formatDuration(Infinity)).toBeUndefined();
  });
});

describe('formatWhen', () => {
  it('gives a date and a time', () => {
    expect(formatWhen('2026-03-01T14:32:11Z')).toBe('2026-03-01 14:32');
  });

  it('gives a day alone when that is all the value is (R16)', () => {
    // An archive folder records a date. Printing a time of day would invent
    // precision this change promises not to invent.
    expect(formatWhen('2026-03-01T23:59:59.999Z', true)).toBe('2026-03-01');
  });

  it('says nothing for a value that is not a time', () => {
    expect(formatWhen(undefined)).toBeUndefined();
    expect(formatWhen('nope')).toBeUndefined();
    expect(formatWhen('')).toBeUndefined();
  });
});

describe('spans on the board model', () => {
  it('a repo with no records reports no timing at all (4.3, 5.3)', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    const m = toBoardModel(await loadProject(d));
    expect(m.anyTiming).toBe(false);
    // No empty span object either: that would read as a measured span of nothing.
    const card = m.columns.flatMap((c) => c.cards).find((c) => c.id === 'add-auth')!;
    expect(card.span).toBeUndefined();
    expect(card.tasks.every((t) => t.span === undefined)).toBe(true);
  });

  it('carries a recorded run and completion onto the task and the change', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n');
    let p = await loadProject(d);
    const key = p.changes[0]!.tasks[0]!.key;
    await appendDecision(d, { by: 't', kind: 'run', runId: 'aaaaaaaa', taskKey: key, changeId: 'add-auth', ts: '2026-03-01T09:00:00.000Z' });
    await appendDecision(d, { by: 't', kind: 'completed', runId: 'aaaaaaaa', outcome: 'pass', ts: '2026-03-01T10:00:00.000Z' });
    p = await loadProject(d);
    const m = toBoardModel(p);
    expect(m.anyTiming).toBe(true);
    const card = m.columns.flatMap((c) => c.cards).find((c) => c.id === 'add-auth')!;
    expect(card.span).toMatchObject({ startedAt: '2026-03-01T09:00:00.000Z', endedAt: '2026-03-01T10:00:00.000Z', durationMs: 3_600_000 });
    expect(card.tasks[0]!.span).toMatchObject({ durationMs: 3_600_000, outcome: 'pass' });
  });

  it('marks an archived finish as coming from the folder, with no duration (R16)', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/archive/2026-02-10-shipped/proposal.md', '# s\n');
    await put(d, 'openspec/changes/archive/2026-02-10-shipped/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    const m = toBoardModel(await loadProject(d));
    const card = m.columns.flatMap((c) => c.cards).find((c) => c.id === 'shipped')!;
    expect(card.span).toMatchObject({ endedAt: '2026-02-10T23:59:59.999Z', finishFromArchive: true });
    expect(card.span!.durationMs).toBeUndefined();
    expect(card.span!.startedAt).toBeUndefined();
  });

  it('a lone start is still running, with no end (1.4)', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n');
    let p = await loadProject(d);
    const key = p.changes[0]!.tasks[0]!.key;
    await appendDecision(d, { by: 't', kind: 'run', runId: 'aaaaaaaa', taskKey: key, changeId: 'add-auth', ts: '2026-03-01T09:00:00.000Z' });
    const m = toBoardModel(await loadProject(d));
    const card = m.columns.flatMap((c) => c.cards).find((c) => c.id === 'add-auth')!;
    expect(card.tasks[0]!.span).toEqual({ startedAt: '2026-03-01T09:00:00.000Z' });
    // And with no end there is no bar to draw.
    expect(toBar(card.tasks[0]!.span!, scale)).toBeUndefined();
  });

  it('an empty model reports no timing', () => {
    expect(noOpenSpecModel('p').anyTiming).toBe(false);
    expect(toBoardModel(undefined).anyTiming).toBe(false);
  });

  it('every geometry a hostile log can produce is still drawable (6.8)', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n- [ ] 1.2 Fix typo in docs\n');
    let p = await loadProject(d);
    const [k1, k2] = p.changes[0]!.tasks.map((t) => t.key);
    // A completion before its start, a far-future one, and a replay.
    await appendDecision(d, { by: 't', kind: 'run', runId: 'aaaaaaaa', taskKey: k1, changeId: 'add-auth', ts: '2026-03-01T09:00:00.000Z' });
    await appendDecision(d, { by: 't', kind: 'completed', runId: 'aaaaaaaa', outcome: 'pass', ts: '2026-03-01T08:00:00.000Z' });
    await appendDecision(d, { by: 't', kind: 'run', runId: 'bbbbbbbb', taskKey: k2, changeId: 'add-auth', ts: '2026-03-01T09:00:00.000Z' });
    await appendDecision(d, { by: 't', kind: 'completed', runId: 'bbbbbbbb', outcome: 'pass', ts: '2099-01-01T00:00:00.000Z' });
    await appendDecision(d, { by: 't', kind: 'completed', runId: 'bbbbbbbb', outcome: 'fail', ts: '2026-03-01T10:00:00.000Z' });
    p = await loadProject(d);
    const m = toBoardModel(p);
    const cards = m.columns.flatMap((c) => c.cards);
    const spans = [...cards.map((c) => c.span ?? {}), ...cards.flatMap((c) => c.tasks.map((t) => t.span ?? {}))];
    const s = timelineScale(spans);
    for (const span of spans) {
      const bar = s ? toBar(span, s) : undefined;
      if (bar) expect(isDrawable(bar), JSON.stringify(span)).toBe(true);
    }
    // The backwards completion gave no duration rather than a negative one.
    const t1 = cards[0]!.tasks.find((t) => t.key === k1)!;
    expect(t1.span).toEqual({ startedAt: '2026-03-01T09:00:00.000Z' });
    expect(formatDuration(t1.span!.durationMs)).toBeUndefined();
  });
});

describe('timeline.ts stays browser-safe', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/timeline.ts', import.meta.url)), 'utf8');

  it('imports nothing at all', () => {
    // The webview bundles for the browser; anything reaching core would pull in
    // node:path and break the bundle, not the typecheck.
    expect([...src.matchAll(/^import .*$/gm)].map((m) => m[0])).toEqual([]);
    expect(src).not.toMatch(/from 'node:/);
    expect(src).not.toMatch(/@specsquad\/core/);
  });
});

describe('mergeSpans: a story\u2019s span from its tasks\u2019 spans', () => {
  it('has no span when no task has one', () => {
    expect(mergeSpans([{}, {}])).toBeUndefined();
    expect(mergeSpans([])).toBeUndefined();
  });

  it('takes the earliest start and latest end when every task finished', () => {
    expect(
      mergeSpans([
        { startedAt: '2026-03-01T08:00:00Z', endedAt: '2026-03-01T09:00:00Z' },
        { startedAt: '2026-03-01T06:00:00Z', endedAt: '2026-03-01T07:00:00Z' },
      ]),
    ).toEqual({ startedAt: '2026-03-01T06:00:00Z', endedAt: '2026-03-01T09:00:00Z' });
  });

  it('stays open while one task is still running', () => {
    // A story is not finished because its finished tasks are. Reporting the
    // latest completion as its end would say it ended with work in flight.
    expect(
      mergeSpans([
        { startedAt: '2026-03-01T06:00:00Z', endedAt: '2026-03-01T07:00:00Z' },
        { startedAt: '2026-03-01T08:00:00Z' },
      ]),
    ).toEqual({ startedAt: '2026-03-01T06:00:00Z' });
  });

  it('stays open while one task has no record at all', () => {
    expect(mergeSpans([{ startedAt: '2026-03-01T06:00:00Z', endedAt: '2026-03-01T07:00:00Z' }, {}])).toEqual({
      startedAt: '2026-03-01T06:00:00Z',
    });
  });

  it('compares by instant, not as text', () => {
    // '2026-03-01T10:00:00+05:00' is 05:00Z — earlier than 06:00Z, though it
    // sorts after it as a string.
    expect(
      mergeSpans([
        { startedAt: '2026-03-01T06:00:00Z', endedAt: '2026-03-01T07:00:00Z' },
        { startedAt: '2026-03-01T10:00:00+05:00', endedAt: '2026-03-01T14:00:00+05:00' },
      ]),
    ).toEqual({ startedAt: '2026-03-01T10:00:00+05:00', endedAt: '2026-03-01T14:00:00+05:00' });
  });

  it('ignores a value that is not a time', () => {
    expect(mergeSpans([{ startedAt: 'soon', endedAt: 'later' }])).toBeUndefined();
    expect(mergeSpans([{ startedAt: '2026-03-01T06:00:00Z', endedAt: 'later' }])).toEqual({
      startedAt: '2026-03-01T06:00:00Z',
    });
  });
});
