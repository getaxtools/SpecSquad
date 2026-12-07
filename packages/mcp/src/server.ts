import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { appendDecision, findTask, loadProject, newRunId, RUN_MARKER_PREFIX, taskSummary, type Project } from '@specsquad/core';

export const SERVER_NAME = 'specsquad';
export const SERVER_VERSION = '0.1.0';

const STATUSES = ['proposed', 'ready', 'in_progress', 'review', 'done', 'archived'] as const;
const taskRef = z.string().min(1).max(200).describe('Task key, unique key prefix, or "<change-id>#<number>" such as add-auth#1.2');
const changeId = z.string().min(1).max(200).regex(/^[^\x00-\x1f]+$/);

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function fail(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/**
 * Build the MCP server for one repo root. Every tool re-reads the repo, so
 * answers always reflect the files on disk (a full load is ~100-200 ms even
 * for large repos). Only record_run and record_review write, and only to
 * .specsquad/decisions.jsonl.
 */
export function createServer(root: string, opts: { by?: string } = {}): McpServer {
  const by = (opts.by ?? 'claude-code').slice(0, 100);
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  const withProject = async (fn: (p: Project) => Promise<ToolResult> | ToolResult): Promise<ToolResult> => {
    try {
      return await fn(await loadProject(root));
    } catch (e) {
      return fail((e as Error).message);
    }
  };

  server.registerTool(
    'list_changes',
    {
      title: 'List OpenSpec changes',
      description: 'All OpenSpec changes with status (proposed, ready, in_progress, review, done, archived) and task progress.',
      inputSchema: { status: z.enum(STATUSES).optional().describe('Only changes with this status') },
    },
    ({ status }) =>
      withProject((p) =>
        ok({
          changes: p.changes
            .filter((c) => !status || c.status === status)
            .map((c) => ({ id: c.id, status: c.status, done: c.done, total: c.total, tags: c.tags, dir: c.dir })),
          warnings: p.warnings.length,
        }),
      ),
  );

  server.registerTool(
    'get_change',
    {
      title: 'Get an OpenSpec change',
      description: 'One change with its tasks, and for each task the routed tier, model, effort, subagent and the reason.',
      inputSchema: { changeId },
    },
    ({ changeId: id }) =>
      withProject((p) => {
        const matches = p.changes.filter((c) => c.id === id);
        const c = matches.find((x) => !x.archived) ?? matches[0];
        if (!c) return fail(`unknown change "${id}"`);
        return ok({ ...c, tasks: c.tasks.map(taskSummary) });
      }),
  );

  server.registerTool(
    'next_task',
    {
      title: 'Next task to run',
      description:
        'The next OpenSpec task to work on, with the tier, model, effort and the subagent to dispatch it to (subagent_type). ' +
        'Returns null when nothing is ready. Set all=true for the whole queue.',
      inputSchema: { all: z.boolean().optional() },
    },
    ({ all }) =>
      withProject((p) => {
        const entries = p.queue.map((e) => ({ rank: e.rank, queueReason: e.reason, ...taskSummary(e.task) }));
        return ok(all ? entries : (entries[0] ?? null));
      }),
  );

  server.registerTool(
    'explain_task',
    {
      title: 'Explain a task routing',
      description: 'Why a task got its tier: override, [tier:x] hint, which policy rule matched, or the default.',
      inputSchema: { task: taskRef },
    },
    ({ task }) =>
      withProject((p) => {
        const t = findTask(p, task);
        return t ? ok(taskSummary(t)) : fail(`no single task matches "${task}"`);
      }),
  );

  server.registerTool(
    'record_run',
    {
      title: 'Record a task run',
      description:
        'Log that a task is being dispatched on its routed tier. Call once per dispatch, before dispatching. ' +
        'Put the returned "marker" line verbatim in the subagent prompt so the cost report can link the run to the task.',
      inputSchema: { task: taskRef },
    },
    ({ task }) =>
      withProject(async (p) => {
        const t = findTask(p, task);
        if (!t) return fail(`no single task matches "${task}"`);
        const r = t.routing;
        const runId = newRunId();
        const rec = await appendDecision(p.root, { by, kind: 'run', taskKey: t.key, changeId: t.changeId, tier: r.tier, model: r.model, effort: r.effort, source: r.source, reason: r.reason, runId });
        return ok({ ...rec, marker: `${RUN_MARKER_PREFIX}${runId}` });
      }),
  );

  server.registerTool(
    'record_review',
    {
      title: 'Record a change review',
      description: 'Log the reviewer result for a change whose tasks are all done. pass moves it from review to done.',
      inputSchema: { changeId, outcome: z.enum(['pass', 'fail']), note: z.string().max(500).optional() },
    },
    ({ changeId: id, outcome, note }) =>
      withProject(async (p) => {
        if (!p.changes.some((c) => c.id === id && !c.archived)) return fail(`unknown change "${id}"`);
        const rec = await appendDecision(p.root, { by, kind: 'review', changeId: id, outcome, ...(note ? { note } : {}) });
        return ok(rec);
      }),
  );

  return server;
}
