#!/usr/bin/env node
import { parseArgs } from 'node:util';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  assertRealRoot,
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
  ProjectStore,
  type Flush,
} from '@specsquad/core';
import { startWatch } from './watch.js';

const HELP = `specsquad — OpenSpec plan + per-task Claude model routing

Usage: specsquad <command> [options]

Commands:
  init                     Write a starter .specsquad/routing.yaml
  validate                 Check the routing policy
  list                     Show changes, status and task tiers
  next                     Show the next task(s) to run and their tier
  watch                    Reprint the queue as the repo changes (Ctrl-C to stop)
  explain <task>           Show why a task got its tier
  gen-agents               Write .claude/agents/specsquad-<tier>.md from the policy
  override <task> <tier>   Pin a task to a tier (written to .specsquad/decisions.jsonl)
  clear <task>             Remove a task's override
  record <task>            Log that the orchestrator ran a task (for metrics)
  complete <runId> pass|fail  Log that a recorded run finished, for its duration
  review <change> pass|fail  Log a review result for a change
  dry-run <policy.yaml>    Show which open tasks change tier under a candidate policy
  report                   Tokens (and cost, if prices are set) per tier and task,
                           from Claude Code's local subagent transcripts

<task> is a task key, a unique key prefix, or <change-id>#<number> (e.g. add-auth#1.2).

Options:
  --cwd <dir>     Repo root (default: current directory)
  --json          Machine-readable output (watch: one JSON object per line)
  --all           next: show the whole queue
  --by <name>     Who made the decision (default: $USER)
  --dry-run       gen-agents: show what would change
  --force         init: overwrite an existing policy
  --transcripts <dir>  report: Claude Code project folder (default: found from --cwd)
  -h, --help
`;

type Opts = { cwd: string; json: boolean; all: boolean; by: string; dryRun: boolean; force: boolean; transcripts?: string };

class UsageError extends Error {}

/**
 * Format characters, line/paragraph separators, soft hyphen (U+00AD) and the Braille blank (U+2800).
 *
 * Zero-width joiner and non-joiner (U+200C, U+200D) are kept, though they are \p{Cf} too: they
 * join rather than reorder, and removing them would break emoji sequences and ordinary Persian,
 * Arabic and Devanagari words in task text.
 */
const REORDERING = /(?![\u200c\u200d])[\p{Cf}\p{Zl}\p{Zp}\u00ad\u2800]/gu;

/**
 * Repo text can carry terminal escape sequences; neutralise control characters (keep \n and \t).
 *
 * Also removes characters that render as nothing or reorder what follows (zero-width spaces, bidi
 * overrides and isolates, the BOM, soft hyphen, line/paragraph separators). Those are not control
 * characters, so they survive the first pass, but a task text or tier name containing them can
 * read on screen as a different task or a different tier — which matters most in `watch`, the one
 * command that redraws the same lines repeatedly.
 */
export function termSafe(s: string): string {
  return s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '�').replace(REORDERING, '');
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
  // `--cwd` comes from whoever ran the command, so it gets the same check as a
  // write target, once here rather than per command: `validate` and `gen-agents`
  // read the policy directly, without going through `loadProject`, and so
  // reported on a folder the write path would have refused. `help` and a bare
  // invocation print usage and read nothing, so they need no usable folder.
  const needsRoot = cmd !== undefined && cmd !== 'help';
  const root = needsRoot ? await assertRealRoot(opts.cwd) : opts.cwd;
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
    case 'watch': {
      return await watchCommand(root, opts);
    }
    case 'complete': {
      const p = await loadProject(root);
      const [runId, outcome] = args;
      if (!runId || !/^[a-z0-9]{8,32}$/.test(runId)) throw new UsageError('missing or malformed <runId>; "specsquad record" prints one');
      if (outcome !== 'pass' && outcome !== 'fail') throw new UsageError('outcome must be pass or fail');
      // The run must exist: a completion naming no run would sit in the log
      // forever, counted by nothing and explaining nothing.
      const run = p.decisions.records.find((r) => r.kind === 'run' && r.runId === runId);
      if (!run) throw new UsageError(`no recorded run with id "${runId}"`);
      if (p.decisions.records.some((r) => r.kind === 'completed' && r.runId === runId)) {
        throw new UsageError(`run "${runId}" is already completed`);
      }
      const rec = await appendDecision(root, { by: opts.by, kind: 'completed', runId, outcome, taskKey: run.taskKey, changeId: run.changeId });
      out(opts, rec, () => `completed run ${runId} (${outcome})`);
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

/** One queue snapshot, as human text. Repo-derived text is sanitised by the caller. */
function formatQueue(p: Project): string {
  const lines: string[] = [];
  const counts = new Map<string, number>();
  for (const c of p.changes) counts.set(c.status, (counts.get(c.status) ?? 0) + 1);
  const summary = STATUS_ORDER.filter((s) => counts.get(s)).map((s) => `${counts.get(s)} ${s.replace('_', ' ')}`);
  lines.push(summary.length ? summary.join(' · ') : 'no OpenSpec changes found');
  for (const e of p.queue.slice(0, 5)) {
    const t = e.task;
    lines.push(`  ${e.rank}. ${t.changeId}#${t.number || '?'}  ${t.routing.tier} (${t.routing.model}, ${t.routing.effort})  ${t.text}`);
  }
  if (p.queue.length > 5) lines.push(`  … and ${p.queue.length - 5} more`);
  if (!p.queue.length) lines.push('  nothing to do: no ready or in-progress tasks');
  for (const o of p.orphans) lines.push(`  warning: override ${o.taskKey} -> ${o.tier}: ${o.problem}`);
  for (const w of p.warnings) lines.push(`  warning: ${w.file}${w.line ? `:${w.line}` : ''}: ${w.message}`);
  return lines.join('\n');
}

/**
 * `watch`: keep the project loaded and reprint the queue as the repo changes.
 *
 * Read-only, like every other command. Emits a whole snapshot per update and
 * never a partial one, so a `--json` consumer can act on any single line.
 */
async function watchCommand(root: string, opts: Opts): Promise<number> {
  const changesDir = path.join(root, 'openspec', 'changes');
  const hasChanges = await fs.stat(changesDir).then((s) => s.isDirectory(), () => false);
  if (!hasChanges) throw new UsageError('no openspec/changes folder here (run this in an OpenSpec repo, or pass --cwd)');

  const store = new ProjectStore(root);
  const write = (s: string) => process.stdout.write(termSafe(s) + '\n');

  /** A snapshot is a whole record: `ok:false` when this update could not be read. */
  const emit = (reason: string, failure?: string): void => {
    const p = store.project;
    const problem = failure ?? store.error?.message;
    if (opts.json) {
      const data = p && !problem
        ? { ok: true, reason, ts: new Date().toISOString(), queue: p.queue.map((e) => ({ rank: e.rank, queueReason: e.reason, ...taskJson(e.task) })), changes: p.changes.map((c) => ({ id: c.id, status: c.status, done: c.done, total: c.total })), orphans: p.orphans, warnings: p.warnings }
        : { ok: false, reason, ts: new Date().toISOString(), error: problem ?? 'project could not be loaded' };
      // One JSON object per line. JSON.stringify escapes control characters but
      // passes bidi and zero-width characters through as themselves, so repo
      // text is sanitised on the way in: a consumer that prints a task text to
      // a terminal gets the same protection the human output has.
      process.stdout.write(JSON.stringify(data, (_k, v) => (typeof v === 'string' ? termSafe(v) : v)) + '\n');
      return;
    }
    if (!p || problem) {
      write(`[${reason}] error: ${problem ?? 'project could not be loaded'}`);
      return;
    }
    write(`[${reason}] ${formatQueue(p)}`);
  };

  let code = 0;
  let done: (() => void) | undefined;
  const finished = new Promise<void>((resolve) => (done = resolve));
  let started = false;

  // The watchers go up before the first read. Loading first would lose any edit
  // made between that read and the watchers becoming live: nothing rescans, so
  // the queue would stay stale while the command claimed to be watching.
  // Batcher coalesces whatever arrives meanwhile, and ProjectStore serialises
  // the load against the first update, so the batch simply flushes after it.
  const handle = await startWatch({
    root,
    onFlush: async (f: Flush) => {
      let failure: string | undefined;
      try {
        await store.applyFlush(f);
      } catch (e) {
        // Keep watching: a transient read error must not end the session.
        failure = e instanceof Error ? e.message : String(e);
      }
      // Updates that beat the initial load are folded into it, not printed before it.
      if (started) emit('update', failure);
    },
    onGone: (reason) => {
      process.stderr.write(`specsquad: ${termSafe(reason)}\n`);
      code = 1;
      done?.();
    },
  });

  const stop = () => {
    code = 0;
    done?.();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  await store.load();
  started = true;
  emit('initial');

  if (!opts.json) write('watching for changes (Ctrl-C to stop)');
  try {
    await finished;
  } finally {
    handle.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
  // A recursive fs.watch keeps the event loop alive even after close(), so setting
  // process.exitCode alone would hang here. Flush stdout, then leave deliberately.
  await new Promise<void>((resolve) => {
    if (process.stdout.write('')) resolve();
    else process.stdout.once('drain', () => resolve());
  });
  process.exit(code);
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
