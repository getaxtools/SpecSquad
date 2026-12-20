import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as z from 'zod/mini';
import '../zod.js';
import { safeAppendFile } from '../fs/safeWrite.js';
import { MAX_FILE_BYTES, tooBigMessage } from '../fs/limits.js';
import { TIER_NAME } from '../policy/schema.js';
import type { ParseWarning } from '../types.js';

export const DECISIONS_PATH = '.specsquad/decisions.jsonl';

const str = (max: number) => z.optional(z.string().check(z.maxLength(max)));

/**
 * A timestamp SpecSquad is willing to read: exactly what `toISOString()` writes.
 *
 * `decisions.jsonl` is committed, so anyone who can open a PR appends a line to
 * it. A length cap alone is not enough. `Date.parse` accepts
 * implementation-defined forms, so `"December 25, 2026 EST"` would give two
 * developers different instants from the same committed file; and the extended
 * year form (`+275760-09-13T00:00:00.000Z`, 27 characters) parses to the largest
 * time value JS has, which would stretch the Timeline's window to 273,000 years
 * and squeeze every real bar to nothing. Requiring the UTC form closes both:
 * `appendDecision` writes `new Date().toISOString()`, which always matches, and
 * a line that does not is dropped with a warning like any other malformed record.
 */
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const recordSchema = z.strictObject({
  ts: z.string().check(z.maxLength(40), z.regex(ISO_UTC)),
  by: z.string().check(z.maxLength(100)),
  /**
   * `run` marks a dispatch and `completed` its end, joined on `runId`. They are
   * separate records because a run may never finish: a start with no completion
   * is a real state and is reported as started, never as an instant task.
   */
  kind: z.enum(['override', 'clear', 'run', 'review', 'completed']),
  taskKey: str(200),
  changeId: str(200),
  tier: z.optional(z.string().check(z.regex(TIER_NAME))),
  model: str(80),
  effort: str(20),
  source: str(20),
  reason: str(500),
  outcome: z.optional(z.enum(['pass', 'fail'])),
  note: str(500),
  /** Set on run records; the orchestrator puts "specsquad-run:<runId>" in the subagent prompt. */
  runId: z.optional(z.string().check(z.regex(/^[a-z0-9]{8,32}$/))),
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
    // Append-only, so this file is the one most likely to grow without anyone
    // noticing; watch re-reads it on every flush.
    const st = await fs.lstat(file);
    if (st.size > MAX_FILE_BYTES) {
      warnings.push({ file: DECISIONS_PATH, message: tooBigMessage(st.size) });
    } else if (st.isFile()) {
      src = await fs.readFile(file, 'utf8');
    }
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
