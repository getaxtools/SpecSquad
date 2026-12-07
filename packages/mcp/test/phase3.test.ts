import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';

const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));

let dir: string;
let client: Client;

type R = { content: { text: string }[]; isError?: boolean };
async function call(name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as R;
  const text = r.content[0]!.text;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json: any = r.isError ? undefined : JSON.parse(text);
  return { isError: !!r.isError, text, json };
}
const decisions = async () =>
  (await readFile(path.join(dir, '.specsquad/decisions.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'specsquad-mcp3-'));
  await cp(FIXTURE, dir, { recursive: true });
  const server = createServer(dir, { by: 'test' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
});
afterEach(async () => {
  await client.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

describe('record_run marker', () => {
  it('returns the record plus a marker that matches its runId', async () => {
    const r = await call('record_run', { task: 'add-auth#1.3' });
    expect(r.json).toMatchObject({ kind: 'run', tier: 'critical', model: 'opus', by: 'test' });
    expect(r.json.runId).toMatch(/^[a-z0-9]{8,32}$/);
    expect(r.json.marker).toBe(`specsquad-run:${r.json.runId}`);
    const [rec] = await decisions();
    expect(rec!.runId).toBe(r.json.runId);
    expect(rec).not.toHaveProperty('marker');
  });

  it('every dispatch gets its own marker', async () => {
    const a = (await call('record_run', { task: 'add-auth#1.2' })).json.marker;
    const b = (await call('record_run', { task: 'add-auth#1.2' })).json.marker;
    expect(a).not.toBe(b);
    expect((await decisions()).map((x) => x.runId)).toEqual([a.split(':')[1], b.split(':')[1]]);
  });

  it('an unknown or ambiguous task is an error: no marker, nothing written', async () => {
    for (const task of ['nope#1', 'add-auth#99', '']) {
      const r = await call('record_run', { task });
      expect(r.isError, task).toBe(true);
      expect(r.text).not.toContain('specsquad-run');
    }
    expect(existsSync(path.join(dir, '.specsquad/decisions.jsonl'))).toBe(false);
  });

  it('tool description tells the orchestrator to paste the marker into the prompt', async () => {
    const { tools } = await client.listTools();
    const t = tools.find((x) => x.name === 'record_run')!;
    expect(t.description).toMatch(/marker/);
  });

  it('the tool list is unchanged by phase 3 (no write tools beyond record_run / record_review)', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['explain_task', 'get_change', 'list_changes', 'next_task', 'record_review', 'record_run']);
  });

  it('a run recorded here is visible to later calls without warnings', async () => {
    await call('record_run', { task: 'add-auth#1.2' });
    const r = await call('list_changes');
    expect(JSON.stringify(r.json)).not.toContain('ignored invalid record');
  });
});
