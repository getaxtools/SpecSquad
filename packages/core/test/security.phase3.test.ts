import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildUsageReport, dryRun, loadProject, parsePolicy, scanSubagentRuns, DEFAULT_POLICY_YAML } from '@specsquad/core';
import type { SubagentRun } from '@specsquad/core';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic', import.meta.url));

function transcript(model: string): string {
  const usage = { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  return [
    { type: 'user', timestamp: '2026-12-06T10:00:00Z', message: { role: 'user', content: 'hello' } },
    { type: 'assistant', message: { id: 'm1', model, usage, content: [{ type: 'text' }] } },
  ]
    .map((r) => JSON.stringify(r))
    .join('\n');
}

describe('Phase 3 security regressions', () => {
  it('rejects tier names inherited from Object.prototype', () => {
    for (const name of ['constructor', 'tostring', 'hasownproperty']) {
      const yaml = DEFAULT_POLICY_YAML.replace(/^tiers:\n/m, `tiers:\n  ${name}: { model: haiku, effort: low }\n`);
      const res = parsePolicy(yaml);
      // lowercase variants like "tostring" are not prototype keys and stay valid
      expect(!!res.policy, name).toBe(!(name in Object.prototype));
    }
  });

  it('usage report and dry run totals do not touch Object.prototype names', async () => {
    const p = await loadProject(FIXTURE);
    const run = (agentType: string): SubagentRun =>
      ({ agentType, tier: agentType.replace(/^specsquad-/, ''), model: 'claude-opus-5-5', effort: 'high', usage: { input: 1, output: 1, cacheWrite: 0, cacheRead: 0 }, refs: [], file: 'x' }) as unknown as SubagentRun;
    const rep = buildUsageReport(p, [run('specsquad-constructor'), run('specsquad-__proto__')], '/tmp');
    expect(rep.byTier.constructor?.runs).toBe(1);
    expect((Object as unknown as { runs?: unknown }).runs).toBeUndefined();
    const dr = dryRun(p, p.policy);
    expect(Object.getPrototypeOf(dr.before)).toBeNull();
    expect(JSON.parse(JSON.stringify(dr.before))).toEqual(dr.before);
  });

  it('skips oversized or non-file meta.json', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'specsquad-meta-'));
    try {
      const sub = path.join(dir, 'session-1', 'subagents');
      await mkdir(sub, { recursive: true });
      await writeFile(path.join(sub, 'agent-1.meta.json'), JSON.stringify({ agentType: 'specsquad-heavy', pad: 'x'.repeat(70 * 1024) }));
      await writeFile(path.join(sub, 'agent-1.jsonl'), transcript('claude-opus-5-5'));
      await mkdir(path.join(sub, 'agent-2.meta.json'));
      await writeFile(path.join(sub, 'agent-2.jsonl'), transcript('claude-opus-5-5'));
      await writeFile(path.join(sub, 'agent-3.meta.json'), JSON.stringify({ agentType: 'specsquad-light' }));
      await writeFile(path.join(sub, 'agent-3.jsonl'), transcript('claude-haiku-5-5'));
      const runs = await scanSubagentRuns(dir);
      expect(runs.map((r) => r.agentType)).toEqual(['specsquad-light']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
