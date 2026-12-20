/**
 * QA probes for `specsquad complete`: the --json shape, runs recorded by
 * something other than the CLI, other commands reading a log that holds
 * completions, and the read-only promise for openspec/.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendDecision, loadProject } from '@specsquad/core';
import { mkdtempReal } from '@test/tmp';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function tmpCopy(): Promise<string> {
  const d = await mkdtempReal('specsquad-complete-');
  dirs.push(d);
  await cp(FIXTURE, d, { recursive: true });
  return d;
}
function sq(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--cwd', cwd], { encoding: 'utf8', env: { ...process.env, USER: 'tester', USERNAME: 'tester' } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
async function snapshot(root: string, skip: (rel: string) => boolean = () => false): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  async function walk(dir: string) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (skip(rel)) continue;
      if (e.isDirectory()) await walk(p);
      else m.set(rel, createHash('sha1').update(await readFile(p)).digest('hex'));
    }
  }
  await walk(root);
  return m;
}

describe('complete, end to end', () => {
  it('--json prints exactly the record that was appended, and exits 0', async () => {
    const d = await tmpCopy();
    const run = JSON.parse(sq(d, 'record', 'add-auth#1.1', '--json').out);
    const r = sq(d, 'complete', run.runId, 'fail', '--json');
    expect(r.code).toBe(0);
    const printed = JSON.parse(r.out);
    expect(printed).toMatchObject({ kind: 'completed', runId: run.runId, outcome: 'fail', taskKey: run.taskKey, changeId: run.changeId, by: 'tester' });
    expect(Number.isNaN(Date.parse(printed.ts))).toBe(false);
    const lines = (await readFile(path.join(d, '.specsquad/decisions.jsonl'), 'utf8')).split('\n').filter(Boolean);
    expect(JSON.parse(lines.at(-1)!)).toEqual(printed);
  });

  it('completes a run recorded by something else (the MCP server writes the same record)', async () => {
    const d = await tmpCopy();
    const p = await loadProject(d);
    const t = p.changes.find((c) => c.id === 'add-auth')!.tasks[0]!;
    await appendDecision(d, { by: 'mcp-agent', kind: 'run', taskKey: t.key, changeId: 'add-auth', tier: t.routing.tier, model: t.routing.model, effort: t.routing.effort, source: t.routing.source, reason: t.routing.reason, runId: 'mcprun0001' });
    const r = sq(d, 'complete', 'mcprun0001', 'pass', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ runId: 'mcprun0001', taskKey: t.key, changeId: 'add-auth' });
    const after = await loadProject(d);
    expect(after.taskSpans.get(t.key)!.outcome).toBe('pass');
    expect(after.taskSpans.get(t.key)!.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('refuses a completion for a run on another machine\u2019s log that is not here (exit non-zero, nothing written)', async () => {
    const d = await tmpCopy();
    const before = await snapshot(d);
    const r = sq(d, 'complete', 'zzzzzzzz', 'pass', '--json');
    expect(r.code).toBe(2);
    expect(await snapshot(d)).toEqual(before);
  });

  it('a completion in the log does not break list, next, report or validate', async () => {
    const d = await tmpCopy();
    const run = JSON.parse(sq(d, 'record', 'add-auth#1.1', '--json').out);
    expect(sq(d, 'complete', run.runId, 'pass').code).toBe(0);
    for (const cmd of [['list', '--json'], ['next', '--json'], ['validate', '--json'], ['list']]) {
      const r = sq(d, ...cmd);
      expect(r.code, `${cmd.join(' ')}: ${r.err}`).toBe(0);
    }
    const list = JSON.parse(sq(d, 'list', '--json').out);
    expect(JSON.stringify(list)).not.toMatch(/NaN|Invalid Date/);

    const tx = await mkdtempReal('specsquad-complete-tx-');
    dirs.push(tx);
    await mkdir(tx, { recursive: true });
    const rep = sq(d, 'report', '--transcripts', tx, '--json');
    expect(rep.code, rep.err).toBe(0);
    // A completion is not a dispatch: the dispatch count stays at one run.
    const report = JSON.parse(rep.out);
    expect(report.belowOpusShare === undefined || typeof report.belowOpusShare === 'number').toBe(true);
    expect(JSON.stringify(report)).not.toMatch(/NaN|Invalid Date/);
  });

  it('a completion does not count as a dispatch in the share of runs below Opus', async () => {
    const d = await tmpCopy();
    const run = JSON.parse(sq(d, 'record', 'add-auth#1.1', '--json').out);
    const tx = await mkdtempReal('specsquad-complete-tx-');
    dirs.push(tx);
    const before = JSON.parse(sq(d, 'report', '--transcripts', tx, '--json').out).belowOpusShare;
    sq(d, 'complete', run.runId, 'pass');
    const after = JSON.parse(sq(d, 'report', '--transcripts', tx, '--json').out).belowOpusShare;
    expect(after).toBe(before);
  });

  it('writes only under .specsquad/: openspec/, policy and agents are byte-identical (R10, 5.4)', async () => {
    const d = await tmpCopy();
    const run = JSON.parse(sq(d, 'record', 'add-auth#1.1', '--json').out);
    const skip = (rel: string) => rel === '.specsquad' || rel.startsWith('.specsquad/');
    const before = await snapshot(d, skip);
    expect(sq(d, 'complete', run.runId, 'pass', '--json').code).toBe(0);
    expect(sq(d, 'complete', run.runId, 'pass', '--json').code).not.toBe(0);
    expect(sq(d, 'complete', 'nope', 'pass').code).not.toBe(0);
    expect(await snapshot(d, skip)).toEqual(before);
  });

  it('survives a CRLF decisions log written by hand', async () => {
    const d = await tmpCopy();
    const run = JSON.parse(sq(d, 'record', 'add-auth#1.1', '--json').out);
    const file = path.join(d, '.specsquad/decisions.jsonl');
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replace(/\n/g, '\r\n'));
    const r = sq(d, 'complete', run.runId, 'pass', '--json');
    expect(r.code, r.err).toBe(0);
    const p = await loadProject(d);
    expect(p.taskSpans.get(run.taskKey)!.endedAt).toBeDefined();
  });

  it('refuses a runId whose only record is a completion (a replayed line cannot be completed again)', async () => {
    const d = await tmpCopy();
    await appendDecision(d, { by: 'x', kind: 'completed', runId: 'orphan001', outcome: 'pass' });
    const r = sq(d, 'complete', 'orphan001', 'pass');
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/no recorded run/);
  });
});
