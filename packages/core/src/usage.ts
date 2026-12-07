import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RUN_MARKER_PREFIX } from './dryrun.js';
import type { Policy } from './policy/schema.js';
import { findTask, taskRef, type Project } from './project.js';

/**
 * Cost per task from Claude Code's own session transcripts.
 *
 * Claude Code keeps one folder per project under ~/.claude/projects/<encoded path>/,
 * one folder per session, and for each subagent run:
 *   <session>/subagents/agent-<id>.meta.json   { agentType, description, ... }
 *   <session>/subagents/agent-<id>.jsonl       first line = prompt; assistant lines carry message.usage
 * A message is written once per content block with the same usage, so usage is counted once per message.id.
 * Only runs of SpecSquad's generated agents (agentType "specsquad-*") are read. Everything stays local.
 */

export interface Usage {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface SubagentRun {
  file: string;
  agentType: string;
  tier: string;
  model: string;
  effort?: string;
  startedAt?: string;
  usage: Usage;
  runId?: string;
  /** "<change>#<n>" references found in the prompt. */
  refs: string[];
}

export interface LinkedRun extends SubagentRun {
  taskKey?: string;
  ref?: string;
  changeId?: string;
  linkedBy?: 'runId' | 'ref';
  cost?: number;
}

export interface Totals {
  runs: number;
  tokens: number;
  usage: Usage;
  cost?: number;
}

export interface UsageReport {
  transcriptsDir: string;
  runs: LinkedRun[];
  byTier: Record<string, Totals>;
  byTask: { taskKey: string; ref: string; changeId: string; text: string; tier: string; totals: Totals }[];
  unlinked: number;
  /** Share of recorded dispatches (decisions "run" records) whose model is not Opus. */
  belowOpusShare?: number;
  pricesConfigured: boolean;
}

const MAX_TRANSCRIPT_BYTES = 50 * 1024 * 1024;
const MAX_META_BYTES = 64 * 1024;
const RUN_RE = new RegExp(`${RUN_MARKER_PREFIX}([a-z0-9]{8,32})`);
const REF_RE = /(?<![\w.-])([a-z0-9][a-z0-9._-]{0,80})#(\d+(?:\.\d+){0,4})(?!\.?\d)/gi;

const zero = (): Usage => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
const sumTokens = (u: Usage) => u.input + u.output + u.cacheWrite + u.cacheRead;
function addUsage(a: Usage, b: Usage): void {
  a.input += b.input;
  a.output += b.output;
  a.cacheWrite += b.cacheWrite;
  a.cacheRead += b.cacheRead;
}

/** Claude Code's folder name for a project path: every non-alphanumeric character becomes "-". */
export function encodeProjectPath(root: string): string {
  return path.resolve(root).replace(/[^A-Za-z0-9]/g, '-');
}

export async function findTranscriptsDir(root: string, opts: { home?: string; configDir?: string } = {}): Promise<string | undefined> {
  const base = path.join(opts.configDir || process.env.CLAUDE_CONFIG_DIR || path.join(opts.home ?? os.homedir(), '.claude'), 'projects');
  const enc = encodeProjectPath(root);
  // Windows drive letters may be recorded in either case.
  const candidates = [enc, enc.charAt(0).toLowerCase() + enc.slice(1), enc.charAt(0).toUpperCase() + enc.slice(1)];
  for (const c of new Set(candidates)) {
    const dir = path.join(base, c);
    if (await fs.stat(dir).then((s) => s.isDirectory(), () => false)) return dir;
  }
  return undefined;
}

function promptText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? String((b as { text?: unknown }).text ?? '') : ''))
      .join('\n');
  }
  return '';
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** Parse one subagent transcript. Returns undefined for files that are not usable. */
export function parseTranscript(src: string, agentType: string, file: string): SubagentRun | undefined {
  const usage = zero();
  const seen = new Set<string>();
  const models = new Map<string, number>();
  let prompt = '';
  let startedAt: string | undefined;
  let effort: string | undefined;
  let gotPrompt = false;
  for (const line of src.split('\n')) {
    if (!line.trim()) continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(row)) continue;
    const msg = isObject(row.message) ? row.message : undefined;
    // The first user row is the dispatch prompt; later user rows are tool results.
    if (!gotPrompt && row.type === 'user' && msg) {
      gotPrompt = true;
      prompt = promptText(msg.content).slice(0, 20_000);
      if (typeof row.timestamp === 'string') startedAt = row.timestamp;
    }
    if (row.type !== 'assistant' || !msg) continue;
    const id = typeof msg.id === 'string' ? msg.id : undefined;
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    const u = msg.usage;
    if (isObject(u)) {
      addUsage(usage, { input: num(u.input_tokens), output: num(u.output_tokens), cacheWrite: num(u.cache_creation_input_tokens), cacheRead: num(u.cache_read_input_tokens) });
    }
    if (typeof msg.model === 'string') models.set(msg.model, (models.get(msg.model) ?? 0) + 1);
    if (typeof row.effort === 'string' && !effort) effort = row.effort.slice(0, 20);
  }
  if (!seen.size && !sumTokens(usage)) return undefined;
  const model = [...models].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'unknown';
  const refs = [...new Set([...prompt.matchAll(REF_RE)].map((m) => `${m[1]}#${m[2]}`))].slice(0, 20);
  const run: SubagentRun = { file, agentType, tier: agentType.replace(/^specsquad-/, ''), model, usage, refs };
  const marker = RUN_RE.exec(prompt);
  if (marker) run.runId = marker[1];
  if (effort) run.effort = effort;
  if (startedAt) run.startedAt = startedAt;
  return run;
}

/** Find every SpecSquad subagent run under a Claude Code project folder. */
export async function scanSubagentRuns(transcriptsDir: string): Promise<SubagentRun[]> {
  const runs: SubagentRun[] = [];
  const sessions = await fs.readdir(transcriptsDir, { withFileTypes: true }).catch(() => []);
  for (const s of sessions) {
    if (!s.isDirectory()) continue;
    const sub = path.join(transcriptsDir, s.name, 'subagents');
    const subSt = await fs.lstat(sub).catch(() => undefined);
    if (!subSt?.isDirectory()) continue;
    const files = await fs.readdir(sub).catch(() => [] as string[]);
    for (const f of files) {
      if (!f.endsWith('.meta.json')) continue;
      const metaPath = path.join(sub, f);
      const metaSt = await fs.lstat(metaPath).catch(() => undefined);
      if (!metaSt?.isFile() || metaSt.size > MAX_META_BYTES) continue;
      let meta: { agentType?: unknown };
      try {
        meta = JSON.parse(await fs.readFile(metaPath, 'utf8')) as { agentType?: unknown };
      } catch {
        continue;
      }
      if (!isObject(meta) || typeof meta.agentType !== 'string' || !/^specsquad-[a-z0-9-]{1,40}$/.test(meta.agentType)) continue;
      const jsonl = path.join(sub, f.replace(/\.meta\.json$/, '.jsonl'));
      const st = await fs.lstat(jsonl).catch(() => undefined);
      if (!st?.isFile() || st.size > MAX_TRANSCRIPT_BYTES) continue;
      const run = parseTranscript(await fs.readFile(jsonl, 'utf8'), meta.agentType, path.join(s.name, 'subagents', path.basename(jsonl)));
      if (run) runs.push(run);
    }
  }
  return runs.sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
}

/** USD cost for a model's usage, if the policy has prices for it (exact id first, then alias contained in the id). */
export function costOf(model: string, u: Usage, prices: Policy['prices']): number | undefined {
  if (!prices) return undefined;
  const p = Object.hasOwn(prices, model) ? prices[model] : Object.entries(prices).find(([k]) => model.includes(k))?.[1];
  if (!p) return undefined;
  return (u.input * p.input + u.output * p.output + u.cacheWrite * (p.cache_write ?? p.input) + u.cacheRead * (p.cache_read ?? p.input)) / 1_000_000;
}

function addTotals(t: Totals, run: LinkedRun): void {
  t.runs++;
  addUsage(t.usage, run.usage);
  t.tokens = sumTokens(t.usage);
  if (run.cost !== undefined) t.cost = (t.cost ?? 0) + run.cost;
}

export function buildUsageReport(project: Project, runs: SubagentRun[], transcriptsDir: string): UsageReport {
  const prices = project.policy.prices;
  const byRunId = new Map(project.decisions.records.filter((r) => r.kind === 'run' && r.runId).map((r) => [r.runId!, r]));
  const allTasks = new Map(project.changes.flatMap((c) => c.tasks.map((t) => [t.key, { t, c }] as const)));

  const linked: LinkedRun[] = runs.map((run) => {
    const out: LinkedRun = { ...run };
    const cost = costOf(run.model, run.usage, prices);
    if (cost !== undefined) out.cost = cost;
    const rec = run.runId ? byRunId.get(run.runId) : undefined;
    if (rec?.taskKey && allTasks.has(rec.taskKey)) {
      const { t, c } = allTasks.get(rec.taskKey)!;
      Object.assign(out, { taskKey: t.key, ref: taskRef(c.id, t.number, t.key), changeId: c.id, linkedBy: 'runId' as const });
      return out;
    }
    const hits = run.refs.map((r) => findTask(project, r)).filter((t): t is NonNullable<typeof t> => !!t);
    const unique = [...new Map(hits.map((t) => [t.key, t])).values()];
    if (unique.length === 1) {
      const t = unique[0]!;
      Object.assign(out, { taskKey: t.key, ref: t.number ? `${t.changeId}#${t.number}` : t.key, changeId: t.changeId, linkedBy: 'ref' as const });
    }
    return out;
  });

  const byTier: Record<string, Totals> = Object.create(null) as Record<string, Totals>;
  const taskTotals = new Map<string, Totals>();
  for (const r of linked) {
    addTotals((byTier[r.tier] ??= { runs: 0, tokens: 0, usage: zero() }), r);
    if (r.taskKey) {
      if (!taskTotals.has(r.taskKey)) taskTotals.set(r.taskKey, { runs: 0, tokens: 0, usage: zero() });
      addTotals(taskTotals.get(r.taskKey)!, r);
    }
  }

  const dispatches = project.decisions.records.filter((r) => r.kind === 'run');
  const report: UsageReport = {
    transcriptsDir,
    runs: linked,
    byTier,
    byTask: [...taskTotals].map(([key, totals]) => {
      const { t, c } = allTasks.get(key)!;
      return { taskKey: key, ref: taskRef(c.id, t.number, key), changeId: c.id, text: t.text, tier: t.routing.tier, totals };
    }).sort((a, b) => (b.totals.cost ?? b.totals.tokens) - (a.totals.cost ?? a.totals.tokens)),
    unlinked: linked.filter((r) => !r.taskKey).length,
    pricesConfigured: !!prices && Object.keys(prices).length > 0,
  };
  if (dispatches.length) report.belowOpusShare = dispatches.filter((r) => !/opus/i.test(r.model ?? '')).length / dispatches.length;
  return report;
}
