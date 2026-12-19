import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createServer } from '../src/server.js';

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));
const ENTRY = fileURLToPath(new URL('../dist/index.js', import.meta.url));

let dir: string;
let client: Client;

type R = { content: { text: string }[]; isError?: boolean };
async function call(name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as R;
  const text = r.content[0]!.text;
  let json: any;
  if (!r.isError) json = JSON.parse(text);
  return { isError: !!r.isError, text, json };
}

async function connect(root: string) {
  const server = createServer(root, { by: 'test' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'specsquad-mcpx-'));
  await cp(FIXTURE, dir, { recursive: true });
});
afterEach(async () => {
  await client?.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

/**
 * The root reaches this server from outside (--cwd, SPECSQUAD_ROOT), so a bad
 * one must come back as a tool failure the caller can read, not a crash and not
 * a silently-served wrong folder.
 */
describe('a root the write path would refuse', () => {
  it('fails the tool call with the reason', async () => {
    const bad = process.platform === 'win32' ? '\\\\?\\C:\\repo' : '//?/C:/repo';
    const server = createServer(bad, { by: 'test' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: 'test', version: '0' });
    await Promise.all([server.connect(a), c.connect(b)]);
    try {
      const r = (await c.callTool({ name: 'list_changes', arguments: {} })) as { content: { text: string }[]; isError?: boolean };
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toMatch(/extended-length and device|not allowed/);
    } finally {
      await c.close();
    }
  });
});

describe('MCP tool behaviour', () => {
  it('tool errors on an invalid policy return isError (no throw), and recover when fixed', async () => {
    await mkdir(path.join(dir, '.specsquad'), { recursive: true });
    await writeFile(path.join(dir, '.specsquad/routing.yaml'), 'version: 1\ndefault: nope\ntiers: {}\n');
    await connect(dir);
    for (const [name, args] of [
      ['list_changes', {}],
      ['get_change', { changeId: 'add-auth' }],
      ['next_task', {}],
      ['explain_task', { task: 'add-auth#1.2' }],
      ['record_run', { task: 'add-auth#1.2' }],
      ['record_review', { changeId: 'add-auth', outcome: 'pass' }],
    ] as const) {
      const r = await call(name, args);
      expect(r.isError, name).toBe(true);
      expect(r.text, name).toMatch(/policy is invalid/);
    }
    expect(existsSync(path.join(dir, '.specsquad/decisions.jsonl'))).toBe(false);
    await rm(path.join(dir, '.specsquad/routing.yaml'));
    expect((await call('next_task')).isError).toBe(false);
  });

  it('YAML syntax error in the policy is also a clean tool error', async () => {
    await mkdir(path.join(dir, '.specsquad'), { recursive: true });
    await writeFile(path.join(dir, '.specsquad/routing.yaml'), 'tiers: [unclosed\n  - : :\n');
    await connect(dir);
    const r = await call('list_changes');
    expect(r.isError).toBe(true);
  });

  it('get_change prefers the active change when an archived one has the same id', async () => {
    await mkdir(path.join(dir, 'openspec/changes/archive/2026-01-01-add-auth'), { recursive: true });
    await writeFile(path.join(dir, 'openspec/changes/archive/2026-01-01-add-auth/proposal.md'), '# old\n');
    await writeFile(path.join(dir, 'openspec/changes/archive/2026-01-01-add-auth/tasks.md'), '## 1. x\n- [x] 1.1 Old thing\n');
    await connect(dir);
    const c = (await call('get_change', { changeId: 'add-auth' })).json;
    expect(c.archived).toBe(false);
    expect(c.dir).toBe('openspec/changes/add-auth');
    expect(c.tasks).toHaveLength(4);
    // archived-only id is still reachable
    const a = (await call('get_change', { changeId: 'initial-setup' })).json;
    expect(a).toMatchObject({ archived: true, status: 'archived' });
  });

  it('get_change tasks carry the flat routing summary incl. agent name', async () => {
    await connect(dir);
    const c = (await call('get_change', { changeId: 'add-auth' })).json;
    expect(c.tasks[2]).toMatchObject({ number: '1.3', tier: 'critical', agent: 'specsquad-critical', source: 'rule' });
    expect(c.tasks[2]).not.toHaveProperty('routing');
  });

  it('record_review with note stores the note; fail outcome keeps change in review', async () => {
    await writeFile(path.join(dir, 'openspec/changes/update-docs/tasks.md'), '## 1. D\n- [x] 1.1 Fix typo in getting started\n- [x] 1.2 Add FAQ section [tier:heavy]\n');
    await connect(dir);
    expect((await call('list_changes', { status: 'review' })).json.changes.map((c: any) => c.id)).toEqual(['update-docs']);
    const rec = (await call('record_review', { changeId: 'update-docs', outcome: 'fail', note: 'missing FAQ links' })).json;
    expect(rec).toMatchObject({ kind: 'review', outcome: 'fail', note: 'missing FAQ links', by: 'test', changeId: 'update-docs' });
    expect((await call('list_changes', { status: 'review' })).json.changes).toHaveLength(1);
    await call('record_review', { changeId: 'update-docs', outcome: 'pass', note: 'x'.repeat(500) });
    expect((await call('list_changes', { status: 'review' })).json.changes).toHaveLength(0);
    expect((await call('list_changes', { status: 'done' })).json.changes.map((c: any) => c.id)).toEqual(['update-docs']);
    const lines = (await readFile(path.join(dir, '.specsquad/decisions.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0].note).toBe('missing FAQ links');
  });

  it('record_review refuses unknown and archived-only changes and writes nothing', async () => {
    await connect(dir);
    expect((await call('record_review', { changeId: 'nope', outcome: 'pass' })).isError).toBe(true);
    expect((await call('record_review', { changeId: 'initial-setup', outcome: 'pass' })).isError).toBe(true);
    expect(existsSync(path.join(dir, '.specsquad/decisions.jsonl'))).toBe(false);
  });

  it('schema rejects oversized / malformed inputs and nothing is written', async () => {
    await connect(dir);
    const bad: [string, Record<string, unknown>][] = [
      ['record_review', { changeId: 'add-auth', outcome: 'pass', note: 'x'.repeat(501) }],
      ['record_review', { changeId: 'x'.repeat(201), outcome: 'pass' }],
      ['record_review', { changeId: '', outcome: 'pass' }],
      ['record_review', { changeId: 'add-auth\nINJECT', outcome: 'pass' }],
      ['record_review', { changeId: 'add-auth', outcome: 'maybe' }],
      ['record_review', { changeId: 'add-auth' }],
      ['record_run', { task: 'x'.repeat(201) }],
      ['record_run', { task: '' }],
      ['record_run', {}],
      ['explain_task', { task: 'a'.repeat(10_000) }],
      ['get_change', { changeId: 'x'.repeat(201) }],
      ['get_change', { changeId: 'a\u0000b' }],
      ['get_change', { changeId: 42 }],
      ['next_task', { all: 'yes' }],
    ];
    for (const [name, args] of bad) {
      const r = (await client.callTool({ name, arguments: args })) as R;
      expect(r.isError, `${name} ${JSON.stringify(args).slice(0, 60)}`).toBe(true);
    }
    expect(existsSync(path.join(dir, '.specsquad/decisions.jsonl'))).toBe(false);
  });

  it('record_run with an ambiguous or unknown ref is an error and writes nothing', async () => {
    await connect(dir);
    expect((await call('record_run', { task: 'add-auth' })).isError).toBe(true); // prefix matches 4 tasks
    expect((await call('record_run', { task: 'zzz#1.1' })).isError).toBe(true);
    expect(existsSync(path.join(dir, '.specsquad/decisions.jsonl'))).toBe(false);
  });

  it('next_task returns null (not an error) when nothing is ready', async () => {
    await rm(path.join(dir, 'openspec/changes'), { recursive: true });
    await mkdir(path.join(dir, 'openspec/changes'), { recursive: true });
    await connect(dir);
    const r = await call('next_task');
    expect(r.json).toBeNull();
    expect((await call('next_task', { all: true })).json).toEqual([]);
  });

  it('repo with no openspec folder: list_changes is empty with a warning, not an error', async () => {
    await rm(path.join(dir, 'openspec'), { recursive: true });
    await connect(dir);
    const r = await call('list_changes');
    expect(r.json).toEqual({ changes: [], warnings: 1 });
  });

  it('picks up on-disk edits between calls (no stale cache)', async () => {
    await connect(dir);
    expect((await call('next_task')).json.number).toBe('1.2');
    await writeFile(path.join(dir, 'openspec/changes/add-auth/tasks.md'), '## 1. B\n- [x] 1.1 a\n- [x] 1.2 b\n- [x] 1.3 c\n- [x] 2.1 d\n');
    expect((await call('next_task')).json.changeId).not.toBe('add-auth');
  });
});

describe('MCP stdio entry point', () => {
  it('speaks only JSON-RPC on stdout; logs go to stderr', async () => {
    expect(existsSync(ENTRY), 'run npm run build first').toBe(true);
    const child = spawn(process.execPath, [ENTRY, '--cwd', dir, '--by', 'stdio-test'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (err += d));
    const send = (m: object) => child.stdin.write(JSON.stringify(m) + '\n');
    const lines = () => out.split('\n').filter(Boolean);
    const waitFor = async (id: number) => {
      for (let i = 0; i < 300; i++) {
        const hit = lines().map((l) => JSON.parse(l)).find((m) => m.id === id);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`no response for ${id}; stdout=${out} stderr=${err}`);
    };
    try {
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
      const init = await waitFor(1);
      expect(init.result.serverInfo.name).toBe('specsquad');
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const list = await waitFor(2);
      expect(list.result.tools.map((t: any) => t.name).sort()).toEqual(['explain_task', 'get_change', 'list_changes', 'next_task', 'record_review', 'record_run']);
      send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'next_task', arguments: {} } });
      const next = await waitFor(3);
      expect(JSON.parse(next.result.content[0].text)).toMatchObject({ changeId: 'add-auth', number: '1.2', agent: 'specsquad-heavy' });
      send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'record_run', arguments: { task: 'add-auth#1.2' } } });
      const run = await waitFor(4);
      expect(JSON.parse(run.result.content[0].text)).toMatchObject({ kind: 'run', by: 'stdio-test' });

      // every stdout line is a JSON-RPC message
      for (const l of lines()) {
        const m = JSON.parse(l);
        expect(m.jsonrpc).toBe('2.0');
      }
      expect(err).toContain('specsquad-mcp serving');
      expect(err).toContain(dir);
      expect(out).not.toContain('specsquad-mcp serving');
    } finally {
      child.stdin.end();
      child.kill();
    }
  });

  it('stays alive and answers with isError when the policy is invalid', async () => {
    await mkdir(path.join(dir, '.specsquad'), { recursive: true });
    await writeFile(path.join(dir, '.specsquad/routing.yaml'), 'version: 1\ndefault: nope\ntiers: {}\n');
    const transport = new StdioClientTransport({ command: process.execPath, args: [ENTRY, '--cwd', dir], stderr: 'pipe' });
    client = new Client({ name: 't', version: '0' });
    await client.connect(transport);
    const r = await call('next_task');
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/policy is invalid/);
    // still alive
    expect((await call('list_changes')).isError).toBe(true);
    expect((await client.listTools()).tools).toHaveLength(6);
  });

  it('works through the SDK stdio client against a valid repo and honours SPECSQUAD_ROOT', async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [ENTRY], env: { ...(process.env as Record<string, string>), SPECSQUAD_ROOT: dir }, stderr: 'pipe' });
    client = new Client({ name: 't', version: '0' });
    await client.connect(transport);
    expect((await call('next_task')).json).toMatchObject({ changeId: 'add-auth' });
  });

  it('garbage on stdin does not crash the server or pollute stdout', async () => {
    const child = spawn(process.execPath, [ENTRY, '--cwd', dir], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stdin.write('this is not json\n{"jsonrpc":"2.0","id":9,"method":"nope"}\n');
    await new Promise((r) => setTimeout(r, 1500));
    expect(child.exitCode).toBeNull();
    for (const l of out.split('\n').filter(Boolean)) expect(JSON.parse(l).jsonrpc).toBe('2.0');
    child.kill();
  });
});
