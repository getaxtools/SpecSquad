import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { safeAppendFile } from '../fs/safeWrite.js';
import { TIER_NAME } from '../policy/schema.js';
import type { ParseWarning } from '../types.js';

export const DECISIONS_PATH = '.specsquad/decisions.jsonl';

const recordSchema = z.strictObject({
  ts: z.string().max(40),
  by: z.string().max(100),
  kind: z.enum(['override', 'clear', 'run', 'review']),
  taskKey: z.string().max(200).optional(),
  changeId: z.string().max(200).optional(),
  tier: z.string().regex(TIER_NAME).optional(),
  model: z.string().max(80).optional(),
  effort: z.string().max(20).optional(),
  source: z.string().max(20).optional(),
  reason: z.string().max(500).optional(),
  outcome: z.enum(['pass', 'fail']).optional(),
  note: z.string().max(500).optional(),
  /** Set on run records; the orchestrator puts "specsquad-run:<runId>" in the subagent prompt. */
  runId: z.string().regex(/^[a-z0-9]{8,32}$/).optional(),
});

export type DecisionRecord = z.infer<typeof recordSchema>;

export interface DecisionsState {
  records: DecisionRecord[];
  /** taskKey -> tier, after applying override/clear in order. */
  overrides: Map<string, { tier: string; by: string; ts: string }>;
  /** changeIds with a passing review record. */
  reviewed: Set<string>;
  warnings: ParseWarning[];
}

export function foldDecisions(records: DecisionRecord[]): Omit<DecisionsState, 'records' | 'warnings'> {
  const overrides = new Map<string, { tier: string; by: string; ts: string }>();
  const reviewed = new Set<string>();
  for (const r of records) {
    if (r.kind === 'override' && r.taskKey && r.tier) overrides.set(r.taskKey, { tier: r.tier, by: r.by, ts: r.ts });
    else if (r.kind === 'clear' && r.taskKey) overrides.delete(r.taskKey);
    else if (r.kind === 'review' && r.changeId) {
      if (r.outcome === 'fail') reviewed.delete(r.changeId);
      else reviewed.add(r.changeId);
    }
  }
  return { overrides, reviewed };
}

export async function readDecisions(root: string): Promise<DecisionsState> {
  const file = path.join(root, DECISIONS_PATH);
  const warnings: ParseWarning[] = [];
  let src = '';
  try {
    src = await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const records: DecisionRecord[] = [];
  src.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    try {
      const parsed = recordSchema.safeParse(JSON.parse(line));
      if (parsed.success) records.push(parsed.data);
      else warnings.push({ file: DECISIONS_PATH, line: i + 1, message: `ignored invalid record: ${parsed.error.issues[0]?.message}` });
    } catch {
      warnings.push({ file: DECISIONS_PATH, line: i + 1, message: 'ignored line that is not JSON (merge conflict?)' });
    }
  });
  return { records, warnings, ...foldDecisions(records) };
}

export async function appendDecision(root: string, record: Omit<DecisionRecord, 'ts'> & { ts?: string }): Promise<DecisionRecord> {
  const full = recordSchema.parse({ ...record, ts: record.ts ?? new Date().toISOString() });
  await safeAppendFile(root, DECISIONS_PATH, JSON.stringify(full) + '\n');
  return full;
}
