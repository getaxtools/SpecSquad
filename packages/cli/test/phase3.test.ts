import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_POLICY_YAML, encodeProjectPath } from '@specsquad/core';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function tmp(prefix = 'specsquad-cli3-'): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
async function repo(): Promise<string> {
  const d = await tmp();
  await cp(FIXTURE, d, { recursive: true });
  return d;
}

interface RunOpts {
  env?: Record<string, string | undefined>;
  spawnCwd?: string;
}
function sq(cwd: string, args: string[], o: RunOpts = {}) {
  const env: Record<string, string | undefined> = { ...process.env, USER: 'tester', USERNAME: 'tester', ...o.env };
  const r = spawnSync(process.execPath, [CLI, ...args, '--cwd', cwd], { encoding: 'utf8', env: env as NodeJS.ProcessEnv, ...(o.spawnCwd ? { cwd: o.spawnCwd } : {}) });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}

async function snapshot(root: string): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  async function walk(dir: string) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else m.set(path.relative(root, p).split(path.sep).join('/'), createHash('sha1').update(await readFile(p)).digest('hex'));
    }
  }
  await walk(root);
  return m;
}

const CANDIDATE_IMPORTS = DEFAULT_POLICY_YAML.replace('text_any: [docs, readme, rename, typo]', 'text_any: [docs, readme, rename, typo, imports]');

async function candidate(content: string, name = 'candidate.yaml'): Promise<string> {
  const d = await tmp('specsquad-cand-');
  const f = path.join(d, name);
  await writeFile(f, content);
  return f;
}

// ------------------------------------------------------------------ transcripts helpers

function transcript(prompt: string, model: string, msgs: { id: string; input: number; output: number }[], ts = '2026-12-06T10:00:00Z'): string {
  const rows: unknown[] = [{ type: 'user', timestamp: ts, message: { role: 'user', content: prompt } }];
  for (const m of msgs) {
    rows.push({ type: 'assistant', effort: 'high', message: { id: m.id, model, usage: { input_tokens: m.input, output_tokens: m.output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, content: [{ type: 'text' }] } });
  }
  return rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
}
async function addRun(tdir: string, id: string, agentType: string, body: string, session = 's1') {
  const sub = path.join(tdir, session, 'subagents');
  await mkdir(sub, { recursive: true });
  await writeFile(path.join(sub, `agent-${id}.meta.json`), JSON.stringify({ agentType }));
  await writeFile(path.join(sub, `agent-${id}.jsonl`), body);
}
async function transcriptsDir(): Promise<string> {
  return tmp('specsquad-tr-');
}

// ================================================================== dry-run

describe('dry-run', () => {
  it('valid candidate: exit 0, JSON shape, the changed task and tier counts', async () => {
    const d = await repo();
    const f = await candidate(CANDIDATE_IMPORTS);
    const r = sq(d, ['dry-run', f, '--json']);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    const j = r.json();
    expect(Object.keys(j).sort()).toEqual(['after', 'before', 'changed', 'openTasks']);
    expect(j.openTasks).toBe(7);
    expect(j.changed).toHaveLength(1);
    expect(j.changed[0]).toMatchObject({
      ref: 'refactor-core#1.2',
      changeId: 'refactor-core',
      text: 'Update imports',
      from: { tier: 'standard', model: 'sonnet', effort: 'medium', source: 'default' },
      to: { tier: 'light', model: 'haiku', effort: 'low', source: 'rule' },
    });
    expect(j.changed[0].to.reason).toContain('imports');
    expect(typeof j.changed[0].taskKey).toBe('string');
    expect(j.after.light).toBe((j.before.light ?? 0) + 1);
    expect(j.after.standard).toBe(j.before.standard - 1);
  });

  it('human output names the task, the move, and the per-tier counts', async () => {
    const d = await repo();
    const r = sq(d, ['dry-run', await candidate(CANDIDATE_IMPORTS)]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('1 of 7 open task(s) would change');
    expect(r.out).toMatch(/refactor-core#1\.2\s+standard \(sonnet\/medium\) -> light \(haiku\/low\)/);
    expect(r.out).toMatch(/open tasks per tier: .*light \d+ -> \d+/);
  });

  it('the same policy as the current one changes nothing (repo with no policy file = built-in default)', async () => {
    const d = await repo();
    const j = sq(d, ['dry-run', await candidate(DEFAULT_POLICY_YAML), '--json']).json();
    expect(j.changed).toEqual([]);
    expect(j.before).toEqual(j.after);
  });

  it('compares against the repo\'s own routing.yaml when there is one', async () => {
    const d = await repo();
    await mkdir(path.join(d, '.specsquad'));
    await writeFile(path.join(d, '.specsquad/routing.yaml'), CANDIDATE_IMPORTS);
    expect(sq(d, ['dry-run', await candidate(CANDIDATE_IMPORTS), '--json']).json().changed).toEqual([]);
    const back = sq(d, ['dry-run', await candidate(DEFAULT_POLICY_YAML), '--json']).json();
    expect(back.changed.map((c: { ref: string }) => c.ref)).toEqual(['refactor-core#1.2']);
    expect(back.changed[0].to.tier).toBe('standard');
  });

  it('keeps overrides; an override to a tier the candidate removes shows as a change', async () => {
    const d = await repo();
    expect(sq(d, ['override', 'refactor-core#1.2', 'critical']).code).toBe(0);
    const only = 'version: 1\ndefault: standard\ntiers:\n  standard: { model: sonnet, effort: medium }\n';
    const j = sq(d, ['dry-run', await candidate(only), '--json']).json();
    const c = j.changed.find((x: { ref: string }) => x.ref === 'refactor-core#1.2');
    expect(c.from).toMatchObject({ tier: 'critical', source: 'override' });
    expect(c.to).toMatchObject({ tier: 'standard', source: 'default' });
    // and the override survives a candidate that still has the tier
    const j2 = sq(d, ['dry-run', await candidate(DEFAULT_POLICY_YAML), '--json']).json();
    expect(j2.changed.find((x: { ref: string }) => x.ref === 'refactor-core#1.2')).toBeUndefined();
  });

  it('invalid candidate: exit 1, stdout empty, stderr has the line number and the problem', async () => {
    const d = await repo();
    const f = await candidate('version: 1\ndefault: nope\ntiers:\n  a: { model: haiku, effort: low }\n');
    for (const extra of [[], ['--json']]) {
      const r = sq(d, ['dry-run', f, ...extra]);
      expect(r.code).toBe(1);
      expect(r.out).toBe('');
      expect(r.err).toContain('routing policy is invalid');
      expect(r.err).toContain('line 2');
      expect(r.err).toContain('unknown tier "nope"');
    }
  });

  it('invalid candidate: YAML syntax error and bad prices both exit 1 with line numbers', async () => {
    const d = await repo();
    const syntax = sq(d, ['dry-run', await candidate('version: 1\ndefault: a\ntiers: [unclosed\n')]);
    expect(syntax.code).toBe(1);
    expect(syntax.err).toMatch(/line \d+/);
    const prices = sq(d, ['dry-run', await candidate(DEFAULT_POLICY_YAML + 'prices:\n  opus: { input: -3, output: 1 }\n')]);
    expect(prices.code).toBe(1);
    expect(prices.err).toMatch(/line \d+/);
    expect(prices.err).toContain('prices');
    expect(prices.out).toBe('');
  });

  it('an empty candidate file is invalid (exit 1), not a crash', async () => {
    const d = await repo();
    const r = sq(d, ['dry-run', await candidate('')]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('invalid');
    expect(r.err).not.toMatch(/\bat .*\.js:\d+/);
  });

  it('oversized candidate is rejected cleanly', async () => {
    const d = await repo();
    const r = sq(d, ['dry-run', await candidate(DEFAULT_POLICY_YAML + '# ' + 'x'.repeat(300_000) + '\n')]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('larger than');
  });

  it('missing candidate file: non-zero exit, one-line error naming the file, nothing on stdout', async () => {
    const d = await repo();
    const r = sq(d, ['dry-run', path.join(d, 'nope.yaml')]);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe('');
    expect(r.err).toContain('nope.yaml');
    expect(r.err.trim().split('\n')).toHaveLength(1);
    expect(r.err).not.toMatch(/\bat .*\.js:\d+/);
  });

  it('missing argument exits 2; a directory as the candidate exits non-zero', async () => {
    const d = await repo();
    const r = sq(d, ['dry-run']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('<policy.yaml>');
    expect(sq(d, ['dry-run', d]).code).not.toBe(0);
  });

  it('a relative candidate path is read from the shell\'s directory', async () => {
    const d = await repo();
    const f = await candidate(CANDIDATE_IMPORTS, 'rel.yaml');
    const r = sq(d, ['dry-run', 'rel.yaml', '--json'], { spawnCwd: path.dirname(f) });
    expect(r.code).toBe(0);
    expect(r.json().changed).toHaveLength(1);
  });

  it('repo with no openspec folder: exit 0 and an empty result', async () => {
    const d = await tmp();
    const f = await candidate(CANDIDATE_IMPORTS);
    const j = sq(d, ['dry-run', f, '--json']);
    expect(j.code).toBe(0);
    expect(j.json()).toEqual({ openTasks: 0, changed: [], before: {}, after: {} });
    const h = sq(d, ['dry-run', f]);
    expect(h.code).toBe(0);
    expect(h.out).toContain('0 of 0 open task(s) would change');
  });

  it('repo whose only tasks are done or archived: nothing open', async () => {
    const d = await tmp();
    await mkdir(path.join(d, 'openspec/changes/only-done'), { recursive: true });
    await writeFile(path.join(d, 'openspec/changes/only-done/tasks.md'), '## 1. A\n- [x] 1.1 Done thing\n');
    await cp(path.join(FIXTURE, 'openspec/changes/archive'), path.join(d, 'openspec/changes/archive'), { recursive: true });
    const j = sq(d, ['dry-run', await candidate(CANDIDATE_IMPORTS), '--json']).json();
    expect(j.openTasks).toBe(0);
  });

  it('handles a Windows-line-ending candidate and a BOM-less UTF-8 policy with non-ASCII text', async () => {
    const d = await repo();
    const f = await candidate(CANDIDATE_IMPORTS.replace(/\n/g, '\r\n').replace('# SpecSquad routing policy.', '# SpecSquad: Zürich policy.'));
    const r = sq(d, ['dry-run', f, '--json']);
    expect(r.code).toBe(0);
    expect(r.json().changed).toHaveLength(1);
  });

  it('neutralises control characters from repo text in human output', async () => {
    const d = await repo();
    const f = path.join(d, 'openspec/changes/refactor-core/tasks.md');
    await writeFile(f, (await readFile(f, 'utf8')).replace('Update imports', 'Update imports \u001b[31mRED\u001b]0;pwned\u0007'));
    const r = sq(d, ['dry-run', await candidate(CANDIDATE_IMPORTS)]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('RED');
    expect(r.out).not.toMatch(/[\u001b\u0007]/);
  });

  it('writes nothing, not even .specsquad/', async () => {
    const d = await repo();
    const before = await snapshot(d);
    expect(sq(d, ['dry-run', await candidate(CANDIDATE_IMPORTS)]).code).toBe(0);
    expect(sq(d, ['dry-run', await candidate('nonsense: [')]).code).toBe(1);
    expect(await snapshot(d)).toEqual(before);
    expect(await readdir(d)).not.toContain('.specsquad');
  });

  it('is deterministic: two runs give identical JSON', async () => {
    const d = await repo();
    const f = await candidate(CANDIDATE_IMPORTS);
    expect(sq(d, ['dry-run', f, '--json']).out).toBe(sq(d, ['dry-run', f, '--json']).out);
  });
});

// ================================================================== record

describe('record marker and runId', () => {
  const MARKER = /^specsquad-run:[a-z0-9]{8,32}$/;

  it('--json: runId + marker agree, and the decisions line carries the same runId', async () => {
    const d = await repo();
    const r = sq(d, ['record', 'add-auth#1.3', '--json']);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(j.runId).toMatch(/^[a-z0-9]{8,32}$/);
    expect(j.marker).toMatch(MARKER);
    expect(j.marker).toBe(`specsquad-run:${j.runId}`);
    const lines = (await readFile(path.join(d, '.specsquad/decisions.jsonl'), 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(1);
    const rec = JSON.parse(lines[0]!);
    expect(rec.runId).toBe(j.runId);
    expect(rec).not.toHaveProperty('marker');
    expect(rec).toMatchObject({ kind: 'run', tier: 'critical', by: 'tester' });
  });

  it('human output contains the marker on its own line and still says "recorded run"', async () => {
    const d = await repo();
    const r = sq(d, ['record', 'add-auth#1.3']);
    expect(r.code).toBe(0);
    const lines = r.out.trim().split('\n');
    expect(lines[0]).toBe('recorded run of add-auth#1.3 on critical');
    const marker = /(specsquad-run:[a-z0-9]+)\s*$/.exec(lines[1]!)?.[1];
    expect(marker).toMatch(MARKER);
    const rec = JSON.parse((await readFile(path.join(d, '.specsquad/decisions.jsonl'), 'utf8')).trim());
    expect(marker).toBe(`specsquad-run:${rec.runId}`);
  });

  it('every record gets a fresh runId, and the log stays valid for list (no warnings)', async () => {
    const d = await repo();
    const ids = new Set<string>();
    for (let i = 0; i < 6; i++) ids.add(sq(d, ['record', 'add-auth#1.2', '--json']).json().runId);
    expect(ids.size).toBe(6);
    const l = sq(d, ['list', '--json']).json();
    expect(l.warnings).toEqual([]);
  });

  it('a failed record (unknown task) writes nothing and prints no marker', async () => {
    const d = await repo();
    const r = sq(d, ['record', 'nope#1']);
    expect(r.code).toBe(2);
    expect(r.out).not.toContain('specsquad-run');
    expect(await readdir(d)).not.toContain('.specsquad');
  });

  it('round trip: record -> subagent prompt with the marker -> report links the run by runId', async () => {
    const d = await repo();
    const { marker } = sq(d, ['record', 'refactor-core#1.1', '--json']).json();
    const t = await transcriptsDir();
    // The prompt does NOT name the task: only the marker can link it.
    await addRun(t, '1', 'specsquad-heavy', transcript(`Please do the next piece of work.\n${marker}`, 'claude-opus-5-5', [{ id: 'm1', input: 100, output: 200 }]));
    const rep = sq(d, ['report', '--transcripts', t, '--json']);
    expect(rep.code).toBe(0);
    const j = rep.json();
    expect(j.runs).toHaveLength(1);
    expect(j.runs[0]).toMatchObject({ ref: 'refactor-core#1.1', linkedBy: 'runId', runId: marker.split(':')[1] });
    expect(j.unlinked).toBe(0);
    expect(j.byTask[0]).toMatchObject({ ref: 'refactor-core#1.1', tier: 'heavy' });
  });
});

// ================================================================== report

describe('report', () => {
  async function fixtureTranscripts() {
    const t = await transcriptsDir();
    await addRun(t, '1', 'specsquad-heavy', transcript('Implement add-auth#1.2 now', 'claude-opus-5-5', [{ id: 'a', input: 1000, output: 2000 }, { id: 'b', input: 10, output: 20 }]), 's1');
    await addRun(t, '2', 'specsquad-light', transcript('Task update-docs#1.1', 'claude-haiku-5-5', [{ id: 'c', input: 500, output: 500 }]), 's2');
    await addRun(t, '3', 'specsquad-standard', transcript('no reference at all', 'claude-sonnet-5-5', [{ id: 'd', input: 7, output: 7 }]), 's2');
    await addRun(t, '4', 'general-purpose', transcript('add-auth#1.3', 'claude-opus-5-5', [{ id: 'e', input: 9, output: 9 }]), 's2');
    return t;
  }

  it('--json shape: top-level keys, run fields, totals with usage; no cost without prices', async () => {
    const d = await repo();
    const t = await fixtureTranscripts();
    const r = sq(d, ['report', '--transcripts', t, '--json']);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(Object.keys(j).sort()).toEqual(['byTask', 'byTier', 'pricesConfigured', 'runs', 'transcriptsDir', 'unlinked']);
    expect(j.transcriptsDir).toBe(t);
    expect(j.pricesConfigured).toBe(false);
    expect(j.runs).toHaveLength(3);
    const heavy = j.runs.find((x: { agentType: string }) => x.agentType === 'specsquad-heavy');
    expect(heavy).toMatchObject({ tier: 'heavy', model: 'claude-opus-5-5', effort: 'high', ref: 'add-auth#1.2', linkedBy: 'ref', changeId: 'add-auth', usage: { input: 1010, output: 2020, cacheRead: 0, cacheWrite: 0 }, refs: ['add-auth#1.2'] });
    expect(heavy).not.toHaveProperty('cost');
    expect(heavy.file).not.toContain(t);
    expect(j.unlinked).toBe(1);
    expect(j.byTier.heavy).toEqual({ runs: 1, tokens: 3030, usage: { input: 1010, output: 2020, cacheRead: 0, cacheWrite: 0 } });
    expect(Object.keys(j.byTier).sort()).toEqual(['heavy', 'light', 'standard']);
    expect(j.byTask.map((x: { ref: string }) => x.ref)).toEqual(['add-auth#1.2', 'update-docs#1.1']);
    expect(j.byTask[0]).toMatchObject({ changeId: 'add-auth', text: 'Implement password hashing', tier: 'heavy' });
    expect(j).not.toHaveProperty('belowOpusShare');
    expect(r.out).not.toMatch(/null|NaN/);
  });

  it('human output without prices: per-tier lines, unlinked count, and the hint to add prices', async () => {
    const d = await repo();
    const t = await fixtureTranscripts();
    const r = sq(d, ['report', '--transcripts', t]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('3 SpecSquad subagent run(s), 1 not linked to a task');
    expect(r.out).toMatch(/heavy\s+1 runs\s+3\.0k tok/);
    expect(r.out).toContain('add-auth#1.2');
    expect(r.out).toContain('no prices in routing.yaml');
    expect(r.out).not.toContain('$');
  });

  it('with prices: cost per run, tier and task; no "no prices" hint; sorted by cost', async () => {
    const d = await repo();
    await mkdir(path.join(d, '.specsquad'));
    await writeFile(path.join(d, '.specsquad/routing.yaml'), DEFAULT_POLICY_YAML + 'prices:\n  opus: { input: 10, output: 50 }\n  haiku: { input: 1, output: 5 }\n');
    const t = await fixtureTranscripts();
    const r = sq(d, ['report', '--transcripts', t, '--json']);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(j.pricesConfigured).toBe(true);
    const heavyCost = (1010 * 10 + 2020 * 50) / 1e6;
    expect(j.byTier.heavy.cost).toBeCloseTo(heavyCost, 9);
    expect(j.byTier.light.cost).toBeCloseTo((500 * 1 + 500 * 5) / 1e6, 9);
    expect(j.byTier.standard).not.toHaveProperty('cost');
    expect(j.byTask[0].totals.cost).toBeCloseTo(heavyCost, 9);
    const human = sq(d, ['report', '--transcripts', t]);
    expect(human.out).toMatch(/\$0\.11/);
    expect(human.out).not.toContain('no prices in routing.yaml');
  });

  it('belowOpusShare reflects recorded dispatches', async () => {
    const d = await repo();
    sq(d, ['record', 'add-auth#1.3']); // critical -> opus
    sq(d, ['record', 'update-docs#1.1']); // light -> haiku
    const t = await fixtureTranscripts();
    const j = sq(d, ['report', '--transcripts', t, '--json']).json();
    expect(j.belowOpusShare).toBe(0.5);
    expect(sq(d, ['report', '--transcripts', t]).out).toContain('dispatches below Opus: 50%');
  });

  it('no transcripts folder for the repo: exit 2 with advice, nothing on stdout', async () => {
    const d = await repo();
    const cfg = await tmp('specsquad-cfg-');
    const r = sq(d, ['report'], { env: { CLAUDE_CONFIG_DIR: cfg } });
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toContain('--transcripts');
  });

  it('finds the folder from --cwd via CLAUDE_CONFIG_DIR when --transcripts is omitted', async () => {
    const d = await repo();
    const cfg = await tmp('specsquad-cfg-');
    const dir = path.join(cfg, 'projects', encodeProjectPath(d));
    await addRun(dir, '1', 'specsquad-heavy', transcript('add-auth#1.2', 'claude-opus-5-5', [{ id: 'a', input: 1, output: 1 }]));
    const r = sq(d, ['report', '--json'], { env: { CLAUDE_CONFIG_DIR: cfg } });
    expect(r.code).toBe(0);
    expect(r.json().transcriptsDir).toBe(dir);
    expect(r.json().runs[0].ref).toBe('add-auth#1.2');
  });

  it('--transcripts pointing at a folder that does not exist is an error (exit 2), not an empty report', async () => {
    const d = await repo();
    const r = sq(d, ['report', '--transcripts', path.join(d, 'no-such-dir'), '--json']);
    expect(r.code).toBe(2);
  });

  it('--transcripts without a value exits 2', async () => {
    const d = await repo();
    const r = spawnSync(process.execPath, [CLI, 'report', '--cwd', d, '--transcripts'], { encoding: 'utf8' });
    expect(r.status).toBe(2);
  });

  it('a transcripts folder with no SpecSquad runs gives an empty report and exit 0', async () => {
    const d = await repo();
    const t = await transcriptsDir();
    await addRun(t, '1', 'general-purpose', transcript('add-auth#1.2', 'claude-opus-5-5', [{ id: 'a', input: 1, output: 1 }]));
    const r = sq(d, ['report', '--transcripts', t, '--json']);
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ runs: [], byTier: {}, byTask: [], unlinked: 0 });
    expect(sq(d, ['report', '--transcripts', t]).out).toContain('0 SpecSquad subagent run(s), 0 not linked to a task');
  });

  it('works in a repo with no OpenSpec folder (everything unlinked)', async () => {
    const d = await tmp();
    const t = await fixtureTranscripts();
    const j = sq(d, ['report', '--transcripts', t, '--json']).json();
    expect(j.runs).toHaveLength(3);
    expect(j.unlinked).toBe(3);
    expect(j.byTask).toEqual([]);
  });

  it('a malformed transcript next to good ones does not break the report', async () => {
    const d = await repo();
    const t = await fixtureTranscripts();
    await addRun(t, 'bad1', 'specsquad-heavy', '[1]\n{"type":"assistant"\n\u0000\u0000', 's3');
    await addRun(t, 'bad2', 'specsquad-heavy', '', 's3');
    const r = sq(d, ['report', '--transcripts', t, '--json']);
    expect(r.code).toBe(0);
    expect(r.json().runs).toHaveLength(3);
  });

  it('a transcript containing a run whose meta.json is the literal null does not break the report', async () => {
    const d = await repo();
    const t = await fixtureTranscripts();
    const sub = path.join(t, 's3', 'subagents');
    await mkdir(sub, { recursive: true });
    await writeFile(path.join(sub, 'agent-x.meta.json'), 'null');
    await writeFile(path.join(sub, 'agent-x.jsonl'), transcript('p', 'claude-opus-5-5', [{ id: 'a', input: 1, output: 1 }]));
    const r = sq(d, ['report', '--transcripts', t, '--json']);
    expect(r.code).toBe(0);
    expect(r.json().runs).toHaveLength(3);
  });

  it('a transcript row with a "null" line does not break the report', async () => {
    const d = await repo();
    const t = await transcriptsDir();
    await addRun(t, '1', 'specsquad-heavy', 'null\n' + transcript('add-auth#1.2', 'claude-opus-5-5', [{ id: 'a', input: 1, output: 1 }]));
    const r = sq(d, ['report', '--transcripts', t, '--json']);
    expect(r.code).toBe(0);
    expect(r.json().runs).toHaveLength(1);
  });

  it('report is read-only: the repo is byte-identical afterwards', async () => {
    const d = await repo();
    sq(d, ['record', 'add-auth#1.2']);
    const t = await fixtureTranscripts();
    const before = await snapshot(d);
    expect(sq(d, ['report', '--transcripts', t]).code).toBe(0);
    expect(sq(d, ['report', '--transcripts', t, '--json']).code).toBe(0);
    expect(await snapshot(d)).toEqual(before);
  });

  it('neutralises control characters from task text in human output', async () => {
    const d = await repo();
    const f = path.join(d, 'openspec/changes/add-auth/tasks.md');
    await writeFile(f, (await readFile(f, 'utf8')).replace('Implement password hashing', 'Implement password hashing \u001b[2J\u001b]0;pwned\u0007'));
    const t = await fixtureTranscripts();
    const r = sq(d, ['report', '--transcripts', t]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('password hashing');
    expect(r.out).not.toMatch(/[\u001b\u0007]/);
  });

  it('a run id pointing at a task that was since edited is reported unlinked (or via an unambiguous ref), not crashed', async () => {
    const d = await repo();
    const { marker } = sq(d, ['record', 'add-auth#1.2', '--json']).json();
    const f = path.join(d, 'openspec/changes/add-auth/tasks.md');
    await writeFile(f, (await readFile(f, 'utf8')).replace('Implement password hashing', 'Implement password hashing with argon2'));
    const t = await transcriptsDir();
    await addRun(t, '1', 'specsquad-heavy', transcript(`do work\n${marker}`, 'claude-opus-5-5', [{ id: 'a', input: 1, output: 1 }]));
    const r = sq(d, ['report', '--transcripts', t, '--json']);
    expect(r.code).toBe(0);
    expect(r.json().runs[0].taskKey).toBeUndefined();
    expect(r.json().unlinked).toBe(1);
  });

  it('links a ref that ends a sentence ("... add-auth#1.2.")', async () => {
    const d = await repo();
    const t = await transcriptsDir();
    await addRun(t, '1', 'specsquad-heavy', transcript('Please implement add-auth#1.2.', 'claude-opus-5-5', [{ id: 'a', input: 1, output: 1 }]));
    const j = sq(d, ['report', '--transcripts', t, '--json']).json();
    expect(j.runs[0].ref).toBe('add-auth#1.2');
  });
});

// ================================================================== safety

describe('safety: the new commands write only inside .specsquad/', () => {
  it('dry-run, report and record leave every file outside .specsquad/ alone', async () => {
    const d = await repo();
    const before = await snapshot(d);
    const t = await transcriptsDir();
    await addRun(t, '1', 'specsquad-heavy', transcript('add-auth#1.2', 'claude-opus-5-5', [{ id: 'a', input: 1, output: 1 }]));
    const cands = await candidate(CANDIDATE_IMPORTS);
    for (const c of [['dry-run', cands], ['dry-run', cands, '--json'], ['report', '--transcripts', t], ['record', 'refactor-core#1.1'], ['record', 'add-auth#1.2', '--json'], ['report', '--transcripts', t, '--json']]) {
      expect(sq(d, c).code, c.join(' ')).toBe(0);
    }
    const after = await snapshot(d);
    const changed = [...after].filter(([p, h]) => before.get(p) !== h).map(([p]) => p);
    for (const p of before.keys()) if (!after.has(p)) changed.push(p);
    expect(changed.filter((p) => !p.startsWith('.specsquad/') && !/^\.claude\/agents\/specsquad-[a-z0-9-]+\.md$/.test(p))).toEqual([]);
    expect(changed).toEqual(['.specsquad/decisions.jsonl']);
  });
});
