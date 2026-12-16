/**
 * Every file SpecSquad reads is one somebody can commit, so every read is
 * bounded. OpenSpec files were already capped; the policy and the decisions log
 * were not, and `watch` re-reads both on every flush.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAX_FILE_BYTES, loadPolicy, loadProject, readDecisions } from '@specsquad/core';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function repo(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), 'specsquad-limits-'));
  dirs.push(d);
  await mkdir(path.join(d, 'openspec', 'changes', 'c'), { recursive: true });
  await mkdir(path.join(d, '.specsquad'), { recursive: true });
  await writeFile(path.join(d, 'openspec', 'changes', 'c', 'proposal.md'), '# c\n');
  await writeFile(path.join(d, 'openspec', 'changes', 'c', 'tasks.md'), '## 1. A\n- [ ] 1.1 One\n');
  return d;
}

/** A file just over the limit, cheap to write. */
const oversized = (filler: string) => filler.repeat(Math.ceil((MAX_FILE_BYTES + 1024) / filler.length));

describe('file size limits', () => {
  it('a huge decisions.jsonl is reported, not loaded', async () => {
    const d = await repo();
    await writeFile(path.join(d, '.specsquad', 'decisions.jsonl'), oversized('{"ts":"2026-01-01T00:00:00Z","by":"x","kind":"run"}\n'));
    const res = await readDecisions(d);
    expect(res.records).toEqual([]);
    expect(res.warnings.map((w) => w.message).join(' ')).toContain('larger than');
  });

  it('an oversized routing.yaml is an error, not a crash', async () => {
    // The policy has its own, tighter cap in parsePolicy (256 KB), so this is a
    // regression guard for that one rather than for MAX_FILE_BYTES.
    const d = await repo();
    const valid = 'version: 1\ndefault: light\ntiers:\n  light: { model: haiku, effort: low }\n';
    const pad = '# padding comment line\n';
    await writeFile(path.join(d, '.specsquad', 'routing.yaml'), valid + pad.repeat(Math.ceil((256 * 1024) / pad.length)));
    const res = await loadPolicy(d);
    expect(res.policy).toBeUndefined();
    expect(res.issues.some((i) => i.severity === 'error' && i.message.includes('larger than'))).toBe(true);
    // The same policy without the padding loads fine, so size is what rejected it.
    await writeFile(path.join(d, '.specsquad', 'routing.yaml'), valid);
    expect((await loadPolicy(d)).policy).toBeDefined();
  });

  it('a huge tasks.md is skipped with a warning', async () => {
    const d = await repo();
    await writeFile(path.join(d, 'openspec', 'changes', 'c', 'tasks.md'), oversized('- [ ] 1.1 A task line\n'));
    const p = await loadProject(d);
    expect(p.warnings.map((w) => w.message).join(' ')).toContain('larger than');
    expect(p.changes.find((c) => c.id === 'c')!.tasks).toEqual([]);
  });

  it('files under the limit are still read', async () => {
    const d = await repo();
    await writeFile(path.join(d, '.specsquad', 'decisions.jsonl'), '{"ts":"2026-01-01T00:00:00Z","by":"x","kind":"review","changeId":"c","outcome":"pass"}\n');
    const res = await readDecisions(d);
    expect(res.records).toHaveLength(1);
    expect(res.warnings).toEqual([]);
    const p = await loadProject(d);
    expect(p.changes.find((c) => c.id === 'c')!.tasks).toHaveLength(1);
  });
});
