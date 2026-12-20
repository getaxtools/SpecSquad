/**
 * QA probes for the timing fold: hand-edited logs, mixed offsets, repeated
 * keys, and the incremental store. Complements timing.test.ts without repeating it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ProjectStore, appendDecision, changeSpan, changeSpanWithArchive, loadProject, taskSpans, type DecisionRecord } from '@specsquad/core';
import { mkdtempReal } from '@test/tmp';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function repo(): Promise<string> {
  const d = await mkdtempReal('specsquad-timingqa-');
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

describe('instants are compared as instants, not as text', () => {
  it('taskSpans picks the earlier instant across offsets', () => {
    // 10:00+05:00 is 05:00Z, which is BEFORE 07:00Z although it sorts after it as a string.
    const spans = taskSpans([run('aaaaaaaa', 'k', '2026-03-01T07:00:00Z'), run('bbbbbbbb', 'k', '2026-03-01T10:00:00+05:00')]);
    expect(spans.get('k')!.startedAt).toBe('2026-03-01T10:00:00+05:00');
  });

  it('taskSpans measures a duration in real time across offsets', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k', '2026-03-01T10:00:00+05:00'), done('aaaaaaaa', '2026-03-01T06:00:00Z')]);
    // 05:00Z to 06:00Z
    expect(spans.get('k')!.durationMs).toBe(3_600_000);
  });

  it('changeSpan picks the earliest start and latest end across offsets', () => {
    const spans = taskSpans([
      run('aaaaaaaa', 'k1', '2026-03-01T07:00:00Z'),
      done('aaaaaaaa', '2026-03-01T08:00:00Z'),
      run('bbbbbbbb', 'k2', '2026-03-01T10:00:00+05:00'), // 05:00Z: the earliest start
      done('bbbbbbbb', '2026-03-01T14:00:00+05:00'), // 09:00Z: the latest end
    ]);
    const s = changeSpan('c', ['k1', 'k2'], spans);
    expect(s.startedAt).toBe('2026-03-01T10:00:00+05:00');
    expect(s.endedAt).toBe('2026-03-01T14:00:00+05:00');
    expect(s.durationMs).toBe(4 * 3_600_000);
  });

  it('two spellings of one instant do not produce a negative or odd duration', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k', '2026-03-01T10:00:00Z'), done('aaaaaaaa', '2026-03-01T10:00:00.000Z')]);
    expect(spans.get('k')!.durationMs).toBe(0);
  });
});

describe('retries', () => {
  it('a completion for a later retry still measures from the first start', () => {
    const spans = taskSpans([
      run('aaaaaaaa', 'k', '2026-03-01T09:00:00Z'),
      run('bbbbbbbb', 'k', '2026-03-01T11:00:00Z'),
      done('bbbbbbbb', '2026-03-01T11:30:00Z', 'fail'),
    ]);
    const s = spans.get('k')!;
    expect(s.startedAt).toBe('2026-03-01T09:00:00Z');
    expect(s.endedAt).toBe('2026-03-01T11:30:00Z');
    expect(s.durationMs).toBe(150 * 60_000);
  });

  it('records out of file order give the same span as in order', () => {
    const recs = [run('aaaaaaaa', 'k', '2026-03-01T09:00:00Z'), done('aaaaaaaa', '2026-03-01T10:00:00Z')];
    // A completion read before its run is still joined.
    expect(taskSpans([...recs].reverse()).get('k')).toEqual(taskSpans(recs).get('k'));
  });
});

describe('hostile keys', () => {
  it('__proto__ and constructor as a task key are ordinary keys (R9)', () => {
    const spans = taskSpans([run('aaaaaaaa', '__proto__', '2026-03-01T09:00:00Z'), done('aaaaaaaa', '2026-03-01T10:00:00Z'), run('bbbbbbbb', 'constructor', '2026-03-01T09:00:00Z')]);
    expect(spans.get('__proto__')!.durationMs).toBe(3_600_000);
    expect(spans.get('constructor')!.startedAt).toBe('2026-03-01T09:00:00Z');
    expect(({} as Record<string, unknown>).startedAt).toBeUndefined();
    expect(changeSpan('c', ['__proto__', 'constructor'], spans).started).toBe(2);
  });

  it('a runId of __proto__ cannot be joined (schema refuses it, and the fold ignores it)', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k', '2026-03-01T09:00:00Z'), done('__proto__', '2026-03-01T10:00:00Z')]);
    expect(spans.get('k')!.endedAt).toBeUndefined();
  });
});

describe('changeSpan with repeated keys', () => {
  it('a key listed twice neither crashes nor makes the change look unfinished', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k', '2026-03-01T09:00:00Z'), done('aaaaaaaa', '2026-03-01T10:00:00Z')]);
    const s = changeSpan('c', ['k', 'k'], spans);
    expect(s.endedAt).toBe('2026-03-01T10:00:00Z');
    expect(s.durationMs).toBe(3_600_000);
    expect(s.completed).toBe(s.started);
  });

  it('a started repeated key and an unfinished one: not ended', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k', '2026-03-01T09:00:00Z'), run('bbbbbbbb', 'j', '2026-03-01T09:30:00Z'), done('aaaaaaaa', '2026-03-01T10:00:00Z')]);
    const s = changeSpan('c', ['k', 'k', 'j'], spans);
    expect(s.endedAt).toBeUndefined();
    expect(s.durationMs).toBeUndefined();
  });

  it('a duplicated task text in one change gets distinct keys and distinct spans', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/c1/proposal.md', '# c\n');
    await put(d, 'openspec/changes/c1/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n- [ ] 1.2 Add auth middleware\n');
    let p = await loadProject(d);
    const [k1, k2] = p.changes[0]!.tasks.map((t) => t.key);
    expect(k1).not.toBe(k2);
    await appendDecision(d, { by: 't', kind: 'run', runId: 'aaaaaaaa', taskKey: k1, changeId: 'c1', ts: '2026-03-01T09:00:00.000Z' });
    await appendDecision(d, { by: 't', kind: 'completed', runId: 'aaaaaaaa', outcome: 'pass', ts: '2026-03-01T09:10:00.000Z' });
    p = await loadProject(d);
    expect(p.taskSpans.get(k1!)!.durationMs).toBe(600_000);
    expect(p.taskSpans.get(k2!)).toBeUndefined();
    // The second copy was never run, so the change is "one of one started tasks finished".
    expect(p.changeSpans[0]).toMatchObject({ started: 1, completed: 1 });
  });
});

describe('archive fallback', () => {
  it('a partially recorded archived change keeps its recorded start, ends at the day, and has no duration', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k', '2026-03-01T09:00:00Z')]);
    const s = changeSpanWithArchive('c', ['k'], spans, '2026-03-02');
    expect(s.startedAt).toBe('2026-03-01T09:00:00Z');
    expect(s.endedAt).toBe('2026-03-02T23:59:59.999Z');
    expect(s.finishFromArchive).toBe(true);
    expect(s.durationMs).toBeUndefined();
  });

  it('a fully recorded archived change keeps its measured end and is not marked as from the archive', () => {
    const spans = taskSpans([run('aaaaaaaa', 'k', '2026-03-01T09:00:00Z'), done('aaaaaaaa', '2026-03-01T10:00:00Z')]);
    const s = changeSpanWithArchive('c', ['k'], spans, '2026-03-05');
    expect(s.endedAt).toBe('2026-03-01T10:00:00Z');
    expect(s.finishFromArchive).toBeUndefined();
    expect(s.durationMs).toBe(3_600_000);
  });
});

describe('the incremental store (item 4)', () => {
  it('a run appended later appears after applyChanges on the decisions file, and a later completion attaches to it', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n');
    const store = new ProjectStore(d);
    await store.load();
    expect(store.project!.taskSpans.size).toBe(0);
    expect(store.project!.changeSpans[0]).toMatchObject({ started: 0, completed: 0 });
    const key = store.project!.changes[0]!.tasks[0]!.key;

    await appendDecision(d, { by: 't', kind: 'run', runId: 'aaaaaaaa', taskKey: key, changeId: 'add-auth', ts: '2026-03-01T09:00:00.000Z' });
    await store.applyChanges(['.specsquad/decisions.jsonl']);
    expect(store.project!.taskSpans.get(key)).toEqual({ taskKey: key, startedAt: '2026-03-01T09:00:00.000Z' });
    expect(store.project!.changeSpans[0]).toMatchObject({ started: 1, completed: 0, startedAt: '2026-03-01T09:00:00.000Z' });
    expect(store.project!.changeSpans[0]!.endedAt).toBeUndefined();

    // The completion arrives in a second batch and joins the earlier run.
    await appendDecision(d, { by: 't', kind: 'completed', runId: 'aaaaaaaa', outcome: 'fail', ts: '2026-03-01T09:20:00.000Z' });
    await store.applyChanges(['.specsquad/decisions.jsonl']);
    expect(store.project!.taskSpans.get(key)).toMatchObject({ endedAt: '2026-03-01T09:20:00.000Z', durationMs: 1_200_000, outcome: 'fail' });
    expect(store.project!.changeSpans[0]).toMatchObject({ started: 1, completed: 1, durationMs: 1_200_000 });

    // Equal to a fresh load.
    const fresh = await loadProject(d);
    expect(store.project!.taskSpans).toEqual(fresh.taskSpans);
    expect(store.project!.changeSpans).toEqual(fresh.changeSpans);
  });

  it('a change archived while the store is open picks up its archive date as the finish', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [x] 1.1 Add auth middleware\n');
    const store = new ProjectStore(d);
    await store.load();
    expect(store.project!.changeSpans[0]!.endedAt).toBeUndefined();
    await put(d, 'openspec/changes/archive/2026-03-04-add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/archive/2026-03-04-add-auth/tasks.md', '## 1. A\n- [x] 1.1 Add auth middleware\n');
    await rm(path.join(d, 'openspec/changes/add-auth'), { recursive: true });
    await store.applyChanges(['openspec/changes/add-auth/tasks.md', 'openspec/changes/archive/2026-03-04-add-auth/tasks.md']);
    const fresh = await loadProject(d);
    expect(store.project!.changeSpans).toEqual(fresh.changeSpans);
    expect(store.project!.changeSpans.find((c) => c.finishFromArchive)?.endedAt).toBe('2026-03-04T23:59:59.999Z');
  });
});

describe('a hand-edited log', () => {
  it('CRLF line endings, a blank line and a malformed line do not lose the good records', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n');
    const key = (await loadProject(d)).changes[0]!.tasks[0]!.key;
    const a = JSON.stringify({ ts: '2026-03-01T09:00:00.000Z', by: 't', kind: 'run', runId: 'aaaaaaaa', taskKey: key, changeId: 'add-auth' });
    const b = JSON.stringify({ ts: '2026-03-01T09:05:00.000Z', by: 't', kind: 'completed', runId: 'aaaaaaaa', outcome: 'pass' });
    await put(d, '.specsquad/decisions.jsonl', `${a}\r\n\r\n{not json\r\n${b}\r\n`);
    const p = await loadProject(d);
    expect(p.taskSpans.get(key)!.durationMs).toBe(300_000);
    expect(p.warnings.some((w) => w.file === '.specsquad/decisions.jsonl')).toBe(true);
  });

  it('a record with an extra field is refused whole, so it gives no span', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n');
    const key = (await loadProject(d)).changes[0]!.tasks[0]!.key;
    await put(d, '.specsquad/decisions.jsonl', JSON.stringify({ ts: '2026-03-01T09:00:00.000Z', by: 't', kind: 'run', runId: 'aaaaaaaa', taskKey: key, changeId: 'add-auth', extra: 1 }) + '\n');
    const p = await loadProject(d);
    expect(p.taskSpans.size).toBe(0);
  });

  it('loading never writes: the decisions file is byte-identical afterwards', async () => {
    const d = await repo();
    await put(d, 'openspec/changes/add-auth/proposal.md', '# a\n');
    await put(d, 'openspec/changes/add-auth/tasks.md', '## 1. A\n- [ ] 1.1 Add auth middleware\n');
    const text = '{"ts":"x","by":"t","kind":"completed","runId":"aaaaaaaa"}\n';
    await put(d, '.specsquad/decisions.jsonl', text);
    await loadProject(d);
    expect(await readFile(path.join(d, '.specsquad/decisions.jsonl'), 'utf8')).toBe(text);
  });
});
