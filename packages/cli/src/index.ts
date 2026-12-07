#!/usr/bin/env node
import { parseArgs } from 'node:util';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  DEFAULT_POLICY_YAML,
  POLICY_PATH,
  PolicyError,
  agentNameForTier,
  appendDecision,
  findTask,
  generateAgents,
  loadPolicy,
  loadProject,
  safeWriteFile,
  taskSummary,
  type Project,
  type TaskView,
  dryRun,
  newRunId,
  RUN_MARKER_PREFIX,
  parsePolicy,
  findTranscriptsDir,
  scanSubagentRuns,
  buildUsageReport,
  formatDryRun,
  formatUsageReport,
} from '@specsquad/core';

const HELP = `specsquad — OpenSpec plan + per-task Claude model routing

Usage: specsquad <command> [options]

Commands:
  init                     Write a starter .specsquad/routing.yaml
  validate                 Check the routing policy
  list                     Show changes, status and task tiers
  next                     Show the next task(s) to run and their tier
  explain <task>           Show why a task got its tier
  gen-agents               Write .claude/agents/specsquad-<tier>.md from the policy
  override <task> <tier>   Pin a task to a tier (written to .specsquad/decisions.jsonl)
  clear <task>             Remove a task's override
  record <task>            Log that the orchestrator ran a task (for metrics)
  review <change> pass|fail  Log a review result for a change
  dry-run <policy.yaml>    Show which open tasks change tier under a candidate policy
  report                   Tokens (and cost, if prices are set) per tier and task,
                           from Claude Code's local subagent transcripts

<task> is a task key, a unique key prefix, or <change-id>#<number> (e.g. add-auth#1.2).

Options:
  --cwd <dir>     Repo root (default: current directory)
  --json          Machine-readable output
  --all           next: show the whole queue
  --by <name>     Who made the decision (default: $USER)
  --dry-run       gen-agents: show what would change
  --force         init: overwrite an existing policy
  --transcripts <dir>  report: Claude Code project folder (default: found from --cwd)
  -h, --help
`;

type Opts = { cwd: string; json: boolean; all: boolean; by: string; dryRun: boolean; force: boolean; transcripts?: string };

class UsageError extends Error {}

/** Repo text can carry terminal escape sequences; neutralise control characters (keep \n and \t). */
export function termSafe(s: string): string {
  return s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '�');
}

function out(opts: Opts, data: unknown, text: () => string): void {
  process.stdout.write(opts.json ? JSON.stringify(data, null, 2) + '\n' : termSafe(text()) + '\n');
}

const taskJson = taskSummary;

function requireTask(p: Project, ref: string | undefined): TaskView {
  if (!ref) throw new UsageError('missing <task>');
  const t = findTask(p, ref);
  if (!t) throw new UsageError(`no single task matches "${ref}"`);
  return t;
}

const STATUS_ORDER = ['in_progress', 'review', 'ready', 'proposed', 'done', 'archived'] as const;

async function run(cmd: string | undefined, args: string[], opts: Opts): Promise<number> {
  const root = opts.cwd;
  switch (cmd) {
    case 'init': {
      const file = path.join(root, POLICY_PATH);
      const exists = await fs.access(file).then(() => true, () => false);
      if (exists && !opts.force) throw new UsageError(`${POLICY_PATH} already exists (use --force to overwrite)`);
      await safeWriteFile(root, POLICY_PATH, DEFAULT_POLICY_YAML);
      out(opts, { written: POLICY_PATH }, () => `wrote ${POLICY_PATH}`);
      return 0;
    }
    case 'validate': {
      const r = await loadPolicy(root);
      const ok = !!r.policy;
      out(opts, { ok, source: r.source, issues: r.issues }, () => {
        const head = r.source === 'builtin' ? `no ${POLICY_PATH}; using the built-in default policy` : `${POLICY_PATH}: ${ok ? 'valid' : 'invalid'}`;
        return [head, ...r.issues.map((i) => `  ${i.severity}: ${i.line ? `line ${i.line}: ` : ''}${i.path ? `${i.path}: ` : ''}${i.message}`)].join('\n');
      });
      return ok ? 0 : 1;
    }
    case 'list': {
      const p = await loadProject(root);
      const changes = [...p.changes].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.id.localeCompare(b.id));
      out(
        opts,
        { changes: changes.map((c) => ({ ...c, tasks: c.tasks.map(taskJson) })), orphans: p.orphans, warnings: p.warnings },
        () => {
          const lines: string[] = [];
          for (const c of changes) {
            lines.push(`${c.status.padEnd(11)} ${c.id}  (${c.done}/${c.total})`);
            if (c.status === 'archived' || c.status === 'done') continue;
            for (const t of c.tasks) {
              lines.push(`  ${t.done ? '[x]' : '[ ]'} ${(t.number || '-').padEnd(5)} ${t.routing.tier.padEnd(9)} ${t.text}`);
            }
          }
          if (!changes.length) lines.push('no OpenSpec changes found');
          for (const o of p.orphans) lines.push(`warning: override ${o.taskKey} -> ${o.tier}: ${o.problem}`);
          for (const w of p.warnings) lines.push(`warning: ${w.file}${w.line ? `:${w.line}` : ''}: ${w.message}`);
          return lines.join('\n');
        },
      );
      return 0;
    }
    case 'next': {
      const p = await loadProject(root);
      const entries = opts.all ? p.queue : p.queue.slice(0, 1);
      const data = entries.map((e) => ({ rank: e.rank, queueReason: e.reason, ...taskJson(e.task) }));
      out(opts, opts.all ? data : (data[0] ?? null), () =>
        data.length
          ? data.map((d) => `${d.rank}. ${d.changeId}#${d.number || '?'}  ${d.tier} (${d.model}, ${d.effort}) -> @${d.agent}\n   ${d.text}\n   why this tier: ${d.reason}\n   why now: ${d.queueReason}`).join('\n')
          : 'nothing to do: no ready or in-progress tasks',
      );
      return 0;
    }
    case 'explain': {
      const p = await loadProject(root);
      const t = requireTask(p, args[0]);
      out(opts, taskJson(t), () =>
        [`${t.changeId}#${t.number}  ${t.text}`, `key:    ${t.key}`, `tier:   ${t.routing.tier} (${t.routing.model}, effort ${t.routing.effort})`, `source: ${t.routing.source}`, `why:    ${t.routing.reason}`].join('\n'),
      );
      return 0;
    }
    case 'gen-agents': {
      const r = await loadPolicy(root);
      if (!r.policy) throw new PolicyError(r.issues);
      const res = await generateAgents(root, r.policy, { dryRun: opts.dryRun });
      out(opts, res, () => {
        const pre = opts.dryRun ? 'would ' : '';
        return [
          ...res.written.map((f) => `${pre}write   ${f}`),
          ...res.removed.map((f) => `${pre}remove  ${f}`),
          ...res.unchanged.map((f) => `unchanged ${f}`),
        ].join('\n');
      });
      return 0;
    }
    case 'override': {
      const p = await loadProject(root);
      const t = requireTask(p, args[0]);
      const tier = args[1];
      if (!tier || !Object.hasOwn(p.policy.tiers, tier)) throw new UsageError(`tier must be one of: ${Object.keys(p.policy.tiers).join(', ')}`);
      const rec = await appendDecision(root, { by: opts.by, kind: 'override', taskKey: t.key, changeId: t.changeId, tier, reason: `was ${t.routing.tier} via ${t.routing.source}` });
      out(opts, rec, () => `${t.changeId}#${t.number}: ${t.routing.tier} -> ${tier}`);
      return 0;
    }
    case 'clear': {
      const p = await loadProject(root);
      const t = requireTask(p, args[0]);
      const rec = await appendDecision(root, { by: opts.by, kind: 'clear', taskKey: t.key, changeId: t.changeId });
      out(opts, rec, () => `${t.changeId}#${t.number}: override cleared`);
      return 0;
    }
    case 'record': {
      const p = await loadProject(root);
      const t = requireTask(p, args[0]);
      const r = t.routing;
      const runId = newRunId();
      const rec = await appendDecision(root, { by: opts.by, kind: 'run', taskKey: t.key, changeId: t.changeId, tier: r.tier, model: r.model, effort: r.effort, source: r.source, reason: r.reason, runId });
      const marker = `${RUN_MARKER_PREFIX}${runId}`;
      out(opts, { ...rec, marker }, () =>
        [`recorded run of ${t.changeId}#${t.number} on ${r.tier}`, `put this line in the subagent prompt so "specsquad report" can link its cost: ${marker}`].join('\n'),
      );
      return 0;
    }
    case 'dry-run': {
      const file = args[0];
      if (!file) throw new UsageError('missing <policy.yaml>');
      const p = await loadProject(root);
      const parsed = parsePolicy(await fs.readFile(path.resolve(file), 'utf8'));
      if (!parsed.policy) throw new PolicyError(parsed.issues);
      const res = dryRun(p, parsed.policy);
      out(opts, res, () => formatDryRun(res));
      return 0;
    }
    case 'report': {
      const p = await loadProject(root);
      const dir = opts.transcripts ?? (await findTranscriptsDir(root));
      if (!dir) throw new UsageError('no Claude Code transcripts found for this repo (pass --transcripts <dir>)');
      if (opts.transcripts && !(await fs.stat(dir).then((s) => s.isDirectory(), () => false))) throw new UsageError('--transcripts is not a folder');
      const rep = buildUsageReport(p, await scanSubagentRuns(dir), dir);
      out(opts, rep, () => formatUsageReport(rep));
      return 0;
    }
    case 'review': {
      const p = await loadProject(root);
      const [changeId, outcome] = args;
      if (!changeId || !p.changes.some((c) => c.id === changeId && !c.archived)) throw new UsageError(`unknown change "${changeId ?? ''}"`);
      if (outcome !== 'pass' && outcome !== 'fail') throw new UsageError('outcome must be pass or fail');
      const rec = await appendDecision(root, { by: opts.by, kind: 'review', changeId, outcome });
      out(opts, rec, () => `review ${outcome} recorded for ${changeId}`);
      return 0;
    }
    case undefined:
    case 'help':
      process.stdout.write(HELP);
      return cmd ? 0 : 2;
    default:
      throw new UsageError(`unknown command "${cmd}"`);
  }
}

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        cwd: { type: 'string' },
        json: { type: 'boolean', default: false },
        all: { type: 'boolean', default: false },
        by: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        transcripts: { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (e) {
    process.stderr.write(`specsquad: ${termSafe((e as Error).message)}\n`);
    return 2;
  }
  const v = parsed.values;
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const opts: Opts = {
    cwd: path.resolve(v.cwd ?? process.cwd()),
    json: v.json ?? false,
    all: v.all ?? false,
    by: (v.by ?? process.env.USER ?? process.env.USERNAME ?? 'unknown').slice(0, 100),
    dryRun: v['dry-run'] ?? false,
    force: v.force ?? false,
    ...(v.transcripts ? { transcripts: path.resolve(v.transcripts) } : {}),
  };
  const [cmd, ...rest] = parsed.positionals;
  try {
    return await run(cmd, rest, opts);
  } catch (e) {
    process.stderr.write(`specsquad: ${termSafe((e as Error).message)}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}

main().then((code) => {
  process.exitCode = code;
});
