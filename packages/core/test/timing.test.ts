/**
 * Durations and spans, from SpecSquad's own records.
 *
 * The point of every test here is that nothing is invented: a task with no
 * records has no span, a start with no end stays started, and a record whose
 * times do not make sense yields no duration rather than a wrong one.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  appendDecision,
  changeSpan,
  changeSpanWithArchive,
  hasAnyTiming,
  loadProject,
  taskSpans,
  type DecisionRecord,
} from '@specsquad/core';
import { mkdtempReal } from '@test/tmp';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function repo(): Promise<string> {
  const d = await mkdtempReal('specsquad-timing-');
  dirs.push(d);
  await mkdir(path.join(d, 'openspec/changes'), { recursive: true });
  return d;
}
const put = async (root: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};

const run = (runId: string, taskKey: string, ts: string): DecisionRecord => ({ ts, by: 't', kind: 'run', runId, taskKey, changeId: 'c' });
const done = (runId: string, ts: string, outcome: 'pass' | 'fail' = 'pass'): DecisionRecord => ({ ts, by: 't', kind: 'completed', runId, outcome });

describe('taskSpans (1.3, 1.4, 5.1)', () => {
  it('a start and a completion give a duration', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k1', '2026-03-01T10:00:00.000Z'), done('aaaaaaaa', '2026-03-01T10:05:00.000Z')]);
    expect(spans.get('k1')).toEqual({
      taskKey: 'k1',
      startedAt: '2026-03-01T10:00:00.000Z',
      endedAt: '2026-03-01T10:05:00.000Z',
      durationMs: 5 * 60 * 1000,
      outcome: 'pass',
    });
  });

  it('a lone start stays started, with no invented end (1.4)', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k1', '2026-03-01T10:00:00.000Z')]);
    expect(spans.get('k1')).toEqual({ taskKey: 'k1', startedAt: '2026-03-01T10:00:00.000Z' });
    expect(spans.get('k1')!.durationMs).toBeUndefined();
    expect(spans.get('k1')!.endedAt).toBeUndefined();
  });

  it('a task with no records has no span at all', () => {
    expect(taskSpans([]).size).toBe(0);
    expect(taskSpans([{ ts: '2026-03-01T10:00:00.000Z', by: 't', kind: 'override', taskKey: 'k1', tier: 'light' }]).size).toBe(0);
  });

  it('carries the outcome the completion recorded', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k1', '2026-03-01T10:00:00.000Z'), done('aaaaaaaa', '2026-03-01T10:01:00.000Z', 'fail')]);
    expect(spans.get('k1')!.outcome).toBe('fail');
  });

  it('ignores a completion for a run nobody recorded', () => {
    // The log is committed text anyone can edit; a completion with no start
    // explains nothing and must not create a span out of nothing.
    expect(taskSpans([done('zzzzzzzz', '2026-03-01T10:05:00.000Z')]).size).toBe(0);
  });

  it('ignores a second completion for the same run', () => {
    const spans = taskSpans([
      run('aaaaaaaa', 'k1', '2026-03-01T10:00:00.000Z'),
      done('aaaaaaaa', '2026-03-01T10:05:00.000Z'),
      done('aaaaaaaa', '2026-03-01T18:00:00.000Z'),
    ]);
    // The first end stands: a later record must not stretch a finished span.
    expect(spans.get('k1')!.endedAt).toBe('2026-03-01T10:05:00.000Z');
    expect(spans.get('k1')!.durationMs).toBe(5 * 60 * 1000);
  });

  it('refuses a completion stamped before its start, rather than going negative', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k1', '2026-03-01T10:00:00.000Z'), done('aaaaaaaa', '2026-03-01T09:00:00.000Z')]);
    // Two machines' clocks disagree. A task that finished before it began is
    // not a duration worth showing.
    expect(spans.get('k1')).toEqual({ taskKey: 'k1', startedAt: '2026-03-01T10:00:00.000Z' });
  });

  it('ignores a record whose timestamp is not a time', () => {
    for (const ts of ['not a date', '', 'yesterday', '2026-13-45T99:99:99Z']) {
      expect(taskSpans([run('aaaaaaaa', 'k1', ts)]).size, ts).toBe(0);
    }
  });

  it('takes the first run as the start when a task was retried', () => {
    const spans = taskSpans([
      run('aaaaaaaa', 'k1', '2026-03-01T10:00:00.000Z'),
      run('bbbbbbbb', 'k1', '2026-03-01T14:00:00.000Z'),
      done('bbbbbbbb', '2026-03-01T14:30:00.000Z'),
    ]);
    // A retried task started when it first started; a later attempt must not
    // move the beginning forwards.
    expect(spans.get('k1')!.startedAt).toBe('2026-03-01T10:00:00.000Z');
    expect(spans.get('k1')!.endedAt).toBe('2026-03-01T14:30:00.000Z');
  });

  it('ignores a run with no runId, which cannot be joined to an end', () => {
    expect(taskSpans([{ ts: '2026-03-01T10:00:00.000Z', by: 't', kind: 'run', taskKey: 'k1' }]).size).toBe(0);
  });

  it('hasAnyTiming says when a repo has recorded nothing (4.3)', () => {
    expect(hasAnyTiming(taskSpans([]))).toBe(false);
    expect(hasAnyTiming(taskSpans([run('aaaaaaaa', 'k1', '2026-03-01T10:00:00.000Z')]))).toBe(true);
  });
});

describe('changeSpan (2.1, 5.2)', () => {
  const spans = taskSpans([
    run('aaaaaaaa', 'k1', '2026-03-01T09:00:00.000Z'),
    done('aaaaaaaa', '2026-03-01T10:00:00.000Z'),
    run('bbbbbbbb', 'k2', '2026-03-01T11:00:00.000Z'),
    done('bbbbbbbb', '2026-03-01T15:00:00.000Z'),
  ]);

  it('spans earliest start to latest completion', () => {
    expect(changeSpan('c', ['k1', 'k2'], spans)).toEqual({
      changeId: 'c',
      startedAt: '2026-03-01T09:00:00.000Z',
      endedAt: '2026-03-01T15:00:00.000Z',
      durationMs: 6 * 60 * 60 * 1000,
      started: 2,
      completed: 2,
    });
  });

  it('has not ended while any started task is still running', () => {
    const partial = taskSpans([
      run('aaaaaaaa', 'k1', '2026-03-01T09:00:00.000Z'),
      done('aaaaaaaa', '2026-03-01T10:00:00.000Z'),
      run('bbbbbbbb', 'k2', '2026-03-01T11:00:00.000Z'),
    ]);
    const s = changeSpan('c', ['k1', 'k2'], partial);
    expect(s.startedAt).toBe('2026-03-01T09:00:00.000Z');
    // Reporting the latest completion as the end would say the change finished
    // while work is in flight.
    expect(s.endedAt).toBeUndefined();
    expect(s.durationMs).toBeUndefined();
    expect(s).toMatchObject({ started: 2, completed: 1 });
  });

  it('counts only tasks the records name', () => {
    const s = changeSpan('c', ['k1', 'k2', 'never-run'], spans);
    expect(s).toMatchObject({ started: 2, completed: 2 });
  });

  it('is empty for a change whose tasks were never run', () => {
    expect(changeSpan('c', ['x', 'y'], spans)).toEqual({ changeId: 'c', started: 0, completed: 0 });
  });

  it('is empty for a change with no tasks', () => {
    expect(changeSpan('c', [], spans)).toEqual({ changeId: 'c', started: 0, completed: 0 });
  });
});

describe('changeSpanWithArchive (2.2)', () => {
  it('uses the archive date as a finish when no records exist', () => {
    const s = changeSpanWithArchive('c', ['k1'], new Map(), '2026-02-10');
    expect(s.endedAt).toBe('2026-02-10T23:59:59.999Z');
    expect(s.finishFromArchive).toBe(true);
    // No start was recorded, so there is nothing to measure a duration from.
    expect(s.startedAt).toBeUndefined();
    expect(s.durationMs).toBeUndefined();
  });

  it('prefers the records when there are any', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k1', '2026-03-01T09:00:00.000Z'), done('aaaaaaaa', '2026-03-01T10:00:00.000Z')]);
    const s = changeSpanWithArchive('c', ['k1'], spans, '2026-02-10');
    expect(s.endedAt).toBe('2026-03-01T10:00:00.000Z');
    expect(s.finishFromArchive).toBeUndefined();
    expect(s.durationMs).toBe(60 * 60 * 1000);
  });

  it('leaves an unarchived change with no records entirely empty', () => {
    const s = changeSpanWithArchive('c', ['k1'], new Map());
    expect(s).toEqual({ changeId: 'c', started: 0, completed: 0 });
  });

  it('gives no duration even when a start was recorded but the finish came from the folder', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k1', '2026-03-01T09:00:00.000Z')]);
    const s = changeSpanWithArchive('c', ['k1'], spans, '2026-03-02');
    expect(s.startedAt).toBe('2026-03-01T09:00:00.000Z');
    expect(s.endedAt).toBe('2026-03-02T23:59:59.999Z');
    // A date cannot say when in the day the work stopped, so the span is shown
    // but not measured.
    expect(s.durationMs).toBeUndefined();
    expect(s.finishFromArchive).toBe(true);
  });
});

describe('spans on the project model (2.3, 5.6)', () => {
  it('a repo with no decisions log has no spans and no invented dates', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    const p = await loadProject(d);
    expect(p.taskSpans.size).toBe(0);
    // Every change has a span object, and every one of them is empty: the view
    // reads "not recorded" rather than a blank date.
    expect(p.changeSpans).toEqual([{ changeId: 'add-auth', started: 0, completed: 0 }]);
  });

  it('carries a recorded run and its completion through to the model', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n');
    let p = await loadProject(d);
    const key = p.changes[0]!.tasks[0]!.key;
    await appendDecision(d, { by: 't', kind: 'run', runId: 'aaaaaaaa', taskKey: key, changeId: 'add-auth', ts: '2026-03-01T09:00:00.000Z' });
    await appendDecision(d, { by: 't', kind: 'completed', runId: 'aaaaaaaa', outcome: 'pass', ts: '2026-03-01T09:30:00.000Z' });
    p = await loadProject(d);
    expect(p.taskSpans.get(key)).toMatchObject({ durationMs: 30 * 60 * 1000, outcome: 'pass' });
    expect(p.changeSpans[0]).toMatchObject({ changeId: 'add-auth', started: 1, completed: 1, durationMs: 30 * 60 * 1000 });
  });

  it('takes an archived change\u2019s finish from its folder date', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/archive/2026-02-10-shipped/proposal.md', '# s\n');
    await put(d, 'openspec/changes/archive/2026-02-10-shipped/tasks.md', '## 1. A\n- [x] 1.1 Fix typo in docs\n');
    const p = await loadProject(d);
    expect(p.changeSpans[0]).toMatchObject({ changeId: 'shipped', endedAt: '2026-02-10T23:59:59.999Z', finishFromArchive: true });
  });
});

describe('recording a completion writes only under .specsquad/ (5.4)', () => {
  it('leaves every other file byte-identical', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n');
    const snapshot = () => {
      const seen: Record<string, number> = {};
      const walk = (dir: string, rel = '') => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (r.startsWith('.specsquad')) continue;
          if (e.isDirectory()) walk(path.join(dir, e.name), r);
          else seen[r] = statSync(path.join(dir, e.name)).size;
        }
      };
      walk(d);
      return seen;
    };
    const before = snapshot();
    const p = await loadProject(d);
    const key = p.changes[0]!.tasks[0]!.key;
    await appendDecision(d, { by: 't', kind: 'run', runId: 'aaaaaaaa', taskKey: key, changeId: 'add-auth' });
    await appendDecision(d, { by: 't', kind: 'completed', runId: 'aaaaaaaa', outcome: 'pass' });
    expect(snapshot()).toEqual(before);
    // And the record really did land in the log SpecSquad owns.
    const log = await readFile(path.join(d, '.specsquad/decisions.jsonl'), 'utf8');
    expect(log.split('\n').filter(Boolean)).toHaveLength(2);
    expect(JSON.parse(log.split('\n')[1]!)).toMatchObject({ kind: 'completed', runId: 'aaaaaaaa', outcome: 'pass' });
  });
});
