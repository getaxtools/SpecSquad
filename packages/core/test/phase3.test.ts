import { describe, expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendDecision,
  buildUsageReport,
  costOf,
  dryRun,
  encodeProjectPath,
  findTask,
  findTranscriptsDir,
  loadProject,
  parsePolicy,
  parseTranscript,
  scanSubagentRuns,
  DEFAULT_POLICY_YAML,
} from '@specsquad/core';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic', import.meta.url));

function transcript(prompt: string, model: string, messages: { id: string; input: number; output: number; read?: number; write?: number }[]): string {
  const rows: unknown[] = [{ type: 'user', timestamp: '2026-12-06T10:00:00Z', message: { role: 'user', content: prompt } }];
  for (const m of messages) {
    const usage = { input_tokens: m.input, output_tokens: m.output, cache_read_input_tokens: m.read ?? 0, cache_creation_input_tokens: m.write ?? 0 };
    // Claude Code writes one row per content block, repeating the usage.
    rows.push({ type: 'assistant', effort: 'high', message: { id: m.id, model, usage, content: [{ type: 'thinking' }] } });
    rows.push({ type: 'assistant', effort: 'high', message: { id: m.id, model, usage, content: [{ type: 'text' }] } });
  }
  return rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
}

describe('dryRun', () => {
  it('lists open tasks whose tier changes, keeping overrides', async () => {
    const p = await loadProject(FIXTURE);
    const candidate = parsePolicy(DEFAULT_POLICY_YAML.replace('text_any: [docs, readme, rename, typo]', 'text_any: [docs, readme, rename, typo, imports]')).policy!;
    const res = dryRun(p, candidate);
    expect(res.changed.map((c) => [c.ref, c.from.tier, c.to.tier])).toEqual([['refactor-core#1.2', 'standard', 'light']]);
    expect(res.openTasks).toBe(7);
    expect(res.after.light).toBe((res.before.light ?? 0) + 1);
    expect(dryRun(p, p.policy).changed).toEqual([]);
  });
});

describe('usage report', () => {
  // Windows-only: a backslash is a path separator there, but an ordinary character
  // on POSIX, where this input resolves against the cwd instead.
  it.runIf(process.platform === 'win32')('encodes project paths like Claude Code', () => {
    expect(encodeProjectPath('D:\\AXTools\\auto-pilot')).toMatch(/^D--AXTools-auto-pilot$/);
  });

  it('counts each message once and finds the run marker and refs', () => {
    const run = parseTranscript(
      transcript('Implement add-auth#1.2 (Implement password hashing)\nspecsquad-run:abcdef123456', 'claude-opus-5-5', [
        { id: 'm1', input: 10, output: 100, read: 1000, write: 500 },
        { id: 'm2', input: 5, output: 50 },
      ]),
      'specsquad-heavy',
      'x.jsonl',
    )!;
    expect(run.usage).toEqual({ input: 15, output: 150, cacheRead: 1000, cacheWrite: 500 });
    expect(run).toMatchObject({ tier: 'heavy', model: 'claude-opus-5-5', effort: 'high', runId: 'abcdef123456', refs: ['add-auth#1.2'] });
  });

  it('prices by exact id, then by alias contained in the id; none without prices', () => {
    const u = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 0 };
    expect(costOf('claude-opus-5-5', u, { opus: { input: 1, output: 2, cache_read: 0.5 } })).toBeCloseTo(3.5);
    expect(costOf('claude-opus-5-5', u, { 'claude-opus-5-5': { input: 2, output: 2 }, opus: { input: 1, output: 1 } })).toBeCloseTo(6);
    expect(costOf('claude-haiku-5-5', u, { opus: { input: 1, output: 1 } })).toBeUndefined();
    expect(costOf('claude-opus-5-5', u, undefined)).toBeUndefined();
  });

  it('scans specsquad subagent runs and links them by run id or by ref', async () => {
    const repo = await mkdtemp(path.join(tmpdir(), 'specsquad-usage-'));
    const home = await mkdtemp(path.join(tmpdir(), 'specsquad-home-'));
    try {
      await cp(FIXTURE, repo, { recursive: true });
      const p0 = await loadProject(repo);
      const t = findTask(p0, 'add-auth#1.2')!;
      await appendDecision(repo, { by: 't', kind: 'run', taskKey: t.key, changeId: 'add-auth', tier: 'heavy', model: 'opus', runId: 'aaaabbbbcccc' });
      await appendDecision(repo, { by: 't', kind: 'run', taskKey: 'x', changeId: 'update-docs', tier: 'light', model: 'haiku', runId: 'ddddeeeeffff' });

      const sub = path.join(home, '.claude', 'projects', encodeProjectPath(repo), 'session-1', 'subagents');
      await mkdir(sub, { recursive: true });
      const write = async (id: string, agentType: string, body: string) => {
        await writeFile(path.join(sub, `agent-${id}.meta.json`), JSON.stringify({ agentType }));
        await writeFile(path.join(sub, `agent-${id}.jsonl`), body);
      };
      await write('1', 'specsquad-heavy', transcript('do it specsquad-run:aaaabbbbcccc', 'claude-opus-5-5', [{ id: 'a', input: 100, output: 1000 }]));
      await write('2', 'specsquad-light', transcript('Task update-docs#1.1: fix typo', 'claude-haiku-5-5', [{ id: 'b', input: 10, output: 100 }]));
      await write('3', 'specsquad-standard', transcript('no reference here', 'claude-sonnet-5-5', [{ id: 'c', input: 1, output: 1 }]));
      await write('4', 'general-purpose', transcript('add-auth#1.2', 'claude-opus-5-5', [{ id: 'd', input: 9, output: 9 }]));

      const dir = await findTranscriptsDir(repo, { home });
      expect(dir).toBe(path.join(home, '.claude', 'projects', encodeProjectPath(repo)));
      const runs = await scanSubagentRuns(dir!);
      expect(runs.map((r) => r.agentType).sort()).toEqual(['specsquad-heavy', 'specsquad-light', 'specsquad-standard']);

      await writeFile(path.join(repo, '.specsquad', 'routing.yaml'), DEFAULT_POLICY_YAML + 'prices:\n  opus: { input: 10, output: 50 }\n  haiku: { input: 1, output: 5 }\n');
      const rep = buildUsageReport(await loadProject(repo), runs, dir!);
      const byAgent = Object.fromEntries(rep.runs.map((r) => [r.agentType, r]));
      expect(byAgent['specsquad-heavy']).toMatchObject({ ref: 'add-auth#1.2', linkedBy: 'runId' });
      expect(byAgent['specsquad-light']).toMatchObject({ ref: 'update-docs#1.1', linkedBy: 'ref' });
      expect(byAgent['specsquad-standard']!.taskKey).toBeUndefined();
      expect(rep.unlinked).toBe(1);
      expect(rep.byTier.heavy!.cost).toBeCloseTo((100 * 10 + 1000 * 50) / 1e6);
      expect(rep.byTier.standard!.cost).toBeUndefined();
      expect(rep.belowOpusShare).toBe(0.5);
      expect(rep.byTask[0]!.ref).toBe('add-auth#1.2');
    } finally {
      await rm(repo, { recursive: true, force: true });
      await rm(home, { recursive: true, force: true });
    }
  });
});
