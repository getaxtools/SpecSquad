import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));
let dir: string;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = r.content[0]!.text;
  return { isError: !!r.isError, text, json: r.isError ? undefined : JSON.parse(text) };
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'specsquad-mcp-'));
  await cp(FIXTURE, dir, { recursive: true });
  const server = createServer(dir, { by: 'test' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
});

afterAll(async () => {
  await client.close();
  await rm(dir, { recursive: true, force: true });
});

describe('specsquad MCP server', () => {
  it('lists its tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['explain_task', 'get_change', 'list_changes', 'next_task', 'record_review', 'record_run']);
  });

  it('list_changes filters by status', async () => {
    const r = await call('list_changes', { status: 'ready' });
    expect(r.json.changes.map((c: { id: string }) => c.id).sort()).toEqual(['refactor-core', 'update-docs']);
  });

  it('next_task returns the head of the queue with its subagent', async () => {
    const r = await call('next_task');
    expect(r.json).toMatchObject({ changeId: 'add-auth', number: '1.2', tier: 'heavy', agent: 'specsquad-heavy', rank: 1 });
    expect((await call('next_task', { all: true })).json).toHaveLength(3);
  });

  it('get_change and explain_task', async () => {
    const c = await call('get_change', { changeId: 'add-auth' });
    expect(c.json.tasks).toHaveLength(4);
    expect((await call('explain_task', { task: 'add-auth#1.3' })).json).toMatchObject({ tier: 'critical', source: 'rule' });
    expect((await call('explain_task', { task: 'nope#9' })).isError).toBe(true);
    expect((await call('get_change', { changeId: 'nope' })).isError).toBe(true);
  });

  it('rejects bad input via schema', async () => {
    const r = (await client.callTool({ name: 'list_changes', arguments: { status: 'bogus' } })) as { isError?: boolean };
    expect(r.isError).toBe(true);
  });

  it('record_run and record_review write only decisions.jsonl', async () => {
    expect((await call('record_run', { task: 'add-auth#1.2' })).json).toMatchObject({ kind: 'run', tier: 'heavy', by: 'test' });
    expect((await call('record_review', { changeId: 'add-auth', outcome: 'pass' })).json).toMatchObject({ kind: 'review' });
    const log = (await readFile(path.join(dir, '.specsquad/decisions.jsonl'), 'utf8')).trim().split('\n');
    expect(log).toHaveLength(2);
  });
});
