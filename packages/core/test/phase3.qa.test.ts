import { afterEach, describe, expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, open, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_POLICY_YAML,
  RUN_MARKER_PREFIX,
  appendDecision,
  buildUsageReport,
  costOf,
  dryRun,
  encodeProjectPath,
  findTask,
  findTranscriptsDir,
  formatDryRun,
  formatUsageReport,
  loadProject,
  newRunId,
  parsePolicy,
  parseTranscript,
  readDecisions,
  scanSubagentRuns,
  type SubagentRun,
} from '@specsquad/core';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic', import.meta.url));

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function tmp(prefix = 'specsquad-qa3-'): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
async function repoCopy(): Promise<string> {
  const d = await tmp();
  await cp(FIXTURE, d, { recursive: true });
  return d;
}

type Msg = { id?: string; input?: unknown; output?: unknown; read?: unknown; write?: unknown; model?: string };
const row = (r: unknown) => JSON.stringify(r);
function assistant(m: Msg, effort?: string) {
  return {
    type: 'assistant',
    ...(effort ? { effort } : {}),
    message: {
      ...(m.id ? { id: m.id } : {}),
      model: m.model ?? 'claude-sonnet-5-5',
      usage: { input_tokens: m.input ?? 0, output_tokens: m.output ?? 0, cache_read_input_tokens: m.read ?? 0, cache_creation_input_tokens: m.write ?? 0 },
      content: [{ type: 'text' }],
    },
  };
}
function transcript(prompt: unknown, msgs: Msg[], ts = '2026-12-06T10:00:00Z'): string {
  return [row({ type: 'user', timestamp: ts, message: { role: 'user', content: prompt } }), ...msgs.map((m) => row(assistant(m)))].join('\n') + '\n';
}

async function writeRun(sub: string, id: string, agentType: string, body: string | undefined, meta: string | undefined = JSON.stringify({ agentType })) {
  await mkdir(sub, { recursive: true });
  if (meta !== undefined) await writeFile(path.join(sub, `agent-${id}.meta.json`), meta);
  if (body !== undefined) await writeFile(path.join(sub, `agent-${id}.jsonl`), body);
}

// ---------------------------------------------------------------- parseTranscript

describe('parseTranscript robustness', () => {
  const good = transcript('Do add-auth#1.2 specsquad-run:aaaabbbbcccc', [{ id: 'm1', input: 1, output: 2 }]);

  it('skips malformed lines (garbage, truncated last line, blank lines, CRLF)', () => {
    const src = ['{not json', '', good.trim(), '   ', '{"type":"assistant","message":{"id":"zz","usa'].join('\r\n');
    const run = parseTranscript(src, 'specsquad-light', 'f')!;
    expect(run.usage).toEqual({ input: 1, output: 2, cacheRead: 0, cacheWrite: 0 });
    expect(run.runId).toBe('aaaabbbbcccc');
  });

  it('tolerates lines that are valid JSON but not objects', () => {
    for (const junk of ['123', '"str"', 'true', '[]', '[1,2]']) {
      const run = parseTranscript(junk + '\n' + good, 'specsquad-light', 'f');
      expect(run?.usage.output, junk).toBe(2);
    }
  });

  it('a meta.json holding the JSON literal null is skipped, not fatal', async () => {
    const root = await tmp();
    const sub = path.join(root, 's1', 'subagents');
    await writeRun(sub, 'n4', 'x', good, 'null');
    await writeRun(sub, 'ok', 'specsquad-light', good);
    expect((await scanSubagentRuns(root)).map((r) => path.basename(r.file))).toEqual(['agent-ok.jsonl']);
  });

  it('a line holding the JSON literal null does not abort the parse', () => {
    expect(() => parseTranscript('null\n' + good, 'specsquad-light', 'f')).not.toThrow();
  });

  it('one transcript with a "null" line does not make scanSubagentRuns reject', async () => {
    const root = await tmp();
    await writeRun(path.join(root, 's1', 'subagents'), '1', 'specsquad-light', 'null\n' + good);
    await writeRun(path.join(root, 's1', 'subagents'), '2', 'specsquad-light', good);
    const runs = await scanSubagentRuns(root);
    expect(runs).toHaveLength(2);
  });

  it('reads the prompt when content is an array of blocks; ignores non-text blocks', () => {
    const content = [
      { type: 'tool_result', content: 'add-auth#1.3 should not count' },
      { type: 'text', text: 'Implement add-auth#1.2' },
      { type: 'image', source: {} },
      { type: 'text', text: 'specsquad-run:aaaabbbbcccc' },
      null,
      'bare string',
      { type: 'text' },
    ];
    const run = parseTranscript(transcript(content, [{ id: 'a', output: 5 }]), 'specsquad-heavy', 'f')!;
    expect(run.refs).toEqual(['add-auth#1.2']);
    expect(run.runId).toBe('aaaabbbbcccc');
  });

  it('non-string, non-array content yields an empty prompt, not a crash', () => {
    for (const content of [null, 42, { type: 'text', text: 'add-auth#1.2' }]) {
      const run = parseTranscript(transcript(content, [{ id: 'a', output: 5 }]), 'specsquad-heavy', 'f')!;
      expect(run.refs).toEqual([]);
      expect(run.runId).toBeUndefined();
    }
  });

  it('returns undefined with no assistant rows (or an empty file)', () => {
    expect(parseTranscript('', 'specsquad-light', 'f')).toBeUndefined();
    expect(parseTranscript('\n\n', 'specsquad-light', 'f')).toBeUndefined();
    expect(parseTranscript(transcript('prompt only', []), 'specsquad-light', 'f')).toBeUndefined();
    expect(parseTranscript(row({ type: 'launched' }) + '\n' + row({ type: 'started' }), 'specsquad-light', 'f')).toBeUndefined();
  });

  it('assistant rows with zero usage still produce a run (message seen)', () => {
    const run = parseTranscript(transcript('p', [{ id: 'a' }]), 'specsquad-light', 'f')!;
    expect(run.usage).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  });

  it('counts rows without a message id individually, and counts repeated ids once', () => {
    const src = transcript('p', [{ output: 10 }, { output: 10 }, { id: 'x', output: 7 }, { id: 'x', output: 7 }, { id: 'x', output: 7 }]);
    expect(parseTranscript(src, 'specsquad-light', 'f')!.usage.output).toBe(10 + 10 + 7);
  });

  it('treats negative, NaN-ish, string and null token counts as 0', () => {
    const src = transcript('p', [
      { id: 'a', input: -5, output: '12', read: null, write: 3 },
      { id: 'b', input: 4, output: Number.POSITIVE_INFINITY },
    ]);
    // JSON.stringify turns Infinity into null.
    expect(parseTranscript(src, 'specsquad-light', 'f')!.usage).toEqual({ input: 4, output: 0, cacheRead: 0, cacheWrite: 3 });
  });

  it('assistant row without usage or message adds nothing', () => {
    const src = [row({ type: 'user', message: { content: 'p' } }), row({ type: 'assistant' }), row({ type: 'assistant', message: { id: 'a', model: 'm' } }), row(assistant({ id: 'b', output: 3 }))].join('\n');
    expect(parseTranscript(src, 'specsquad-light', 'f')!.usage.output).toBe(3);
  });

  it('picks the most frequent model; "unknown" if none recorded', () => {
    const src = transcript('p', [
      { id: 'a', model: 'claude-haiku-5-5', output: 1 },
      { id: 'b', model: 'claude-sonnet-5-5', output: 1 },
      { id: 'c', model: 'claude-sonnet-5-5', output: 1 },
    ]);
    expect(parseTranscript(src, 'specsquad-standard', 'f')!.model).toBe('claude-sonnet-5-5');
    const noModel = [row({ type: 'user', message: { content: 'p' } }), row({ type: 'assistant', message: { id: 'a', usage: { output_tokens: 4 } } })].join('\n');
    expect(parseTranscript(noModel, 'specsquad-standard', 'f')).toMatchObject({ model: 'unknown', usage: { output: 4 } });
  });

  it('effort is the first effort seen, truncated; startedAt comes from the first row', () => {
    const src = [
      row({ type: 'user', timestamp: '2026-12-06T10:00:00Z', message: { content: 'p' } }),
      row(assistant({ id: 'a', output: 1 }, 'x'.repeat(100))),
      row(assistant({ id: 'b', output: 1 }, 'low')),
    ].join('\n');
    const run = parseTranscript(src, 'specsquad-light', 'f')!;
    expect(run.effort).toBe('x'.repeat(20));
    expect(run.startedAt).toBe('2026-12-06T10:00:00Z');
    expect(run.tier).toBe('light');
  });

  it('collects refs: unique, with dotted numbers, not inside other words/paths; at most 20', () => {
    const prompt = [
      'add-auth#1.2 add-auth#1.2 (again)',
      'foo.bar#1 and v1.2#3',
      '#1 alone and issue#abc',
      'a#1.2.3.4.5 deep',
      'ends with a-b#7)',
    ].join('\n');
    const run = parseTranscript(transcript(prompt, [{ id: 'a', output: 1 }]), 'specsquad-light', 'f')!;
    expect(run.refs).toContain('add-auth#1.2');
    expect(run.refs.filter((r) => r === 'add-auth#1.2')).toHaveLength(1);
    expect(run.refs).toContain('a-b#7');
    expect(run.refs).not.toContain('#1');
    const many = Array.from({ length: 50 }, (_, i) => `c${i}#1`).join(' ');
    expect(parseTranscript(transcript(many, [{ id: 'a', output: 1 }]), 'specsquad-light', 'f')!.refs).toHaveLength(20);
  });

  it('finds a ref that ends a sentence or is followed by a comma/colon', () => {
    const refs = (p: string) => parseTranscript(transcript(p, [{ id: 'a', output: 1 }]), 'specsquad-light', 'f')!.refs;
    expect(refs('Please implement add-auth#1.2.')).toEqual(['add-auth#1.2']);
    expect(refs('Do add-auth#1.2, then stop')).toEqual(['add-auth#1.2']);
    expect(refs('Task add-auth#1.2: hashing')).toEqual(['add-auth#1.2']);
    expect(refs('Task add-auth#1.2.\nNext line')).toEqual(['add-auth#1.2']);
  });

  it('run marker needs 8-32 lowercase alphanumerics; uppercase or short ids are ignored', () => {
    const t = (p: string) => parseTranscript(transcript(p, [{ id: 'a', output: 1 }]), 'specsquad-light', 'f')!.runId;
    expect(t(`${RUN_MARKER_PREFIX}abcdef12`)).toBe('abcdef12');
    expect(t(`${RUN_MARKER_PREFIX}abcdef1`)).toBeUndefined();
    expect(t(`${RUN_MARKER_PREFIX}ABCDEF123456`)).toBeUndefined();
    expect(t(`before ${RUN_MARKER_PREFIX}${newRunId()} after`)).toMatch(/^[a-z0-9]{12}$/);
    // 40 chars: the schema for decisions says max 32; the parser must not invent a different id from a longer token
    const long = 'a'.repeat(40);
    const got = t(`${RUN_MARKER_PREFIX}${long}`);
    expect(got === undefined || got === long.slice(0, 32)).toBe(true);
  });

  it('a huge prompt is capped: run id near the start is found and parsing stays fast', () => {
    const big = `specsquad-run:aaaabbbbcccc add-auth#1.2 ${'x'.repeat(5_000_000)}`;
    const t0 = Date.now();
    const run = parseTranscript(transcript(big, [{ id: 'a', output: 1 }]), 'specsquad-light', 'f')!;
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(run.runId).toBe('aaaabbbbcccc');
    expect(run.refs).toEqual(['add-auth#1.2']);
  });

  it('characterisation: text past the first 20000 prompt characters is not scanned', () => {
    const late = `${'x'.repeat(30_000)}\nspecsquad-run:aaaabbbbcccc add-auth#1.2`;
    const run = parseTranscript(transcript(late, [{ id: 'a', output: 1 }]), 'specsquad-light', 'f')!;
    expect(run.runId).toBeUndefined();
    expect(run.refs).toEqual([]);
  });

  it('pathological prompts do not blow up the ref regex', () => {
    const nasty = ['a'.repeat(20_000), 'a.'.repeat(10_000), 'a-'.repeat(10_000) + '#', ('a#1.' + '1.'.repeat(4)).repeat(2000), '#'.repeat(20_000)];
    for (const p of nasty) {
      const t0 = Date.now();
      parseTranscript(transcript(p, [{ id: 'a', output: 1 }]), 'specsquad-light', 'f');
      expect(Date.now() - t0, p.slice(0, 12)).toBeLessThan(1500);
    }
  });

  it('takes the prompt from the first user row even when a non-user row comes first', () => {
    const src = [row({ type: 'file-history-snapshot' }), row({ type: 'user', message: { content: 'add-auth#1.2 specsquad-run:aaaabbbbcccc' } }), row(assistant({ id: 'a', output: 1 }))].join('\n');
    const run = parseTranscript(src, 'specsquad-light', 'f')!;
    expect(run.runId).toBe('aaaabbbbcccc');
  });
});

// ---------------------------------------------------------------- scanSubagentRuns

describe('scanSubagentRuns', () => {
  const body = (prompt = 'add-auth#1.2') => transcript(prompt, [{ id: 'a', input: 1, output: 1 }]);

  it('returns [] for a missing dir, an empty dir, and stray files', async () => {
    const root = await tmp();
    expect(await scanSubagentRuns(path.join(root, 'nope'))).toEqual([]);
    expect(await scanSubagentRuns(root)).toEqual([]);
    await writeFile(path.join(root, 'stray.jsonl'), body());
    await mkdir(path.join(root, 's1'));
    await writeFile(path.join(root, 's1', 'agent-1.jsonl'), body());
    expect(await scanSubagentRuns(root)).toEqual([]);
  });

  it('only reads agentType specsquad-<name>', async () => {
    const root = await tmp();
    const sub = path.join(root, 's1', 'subagents');
    const types = ['general-purpose', 'specsquad', 'specsquad-', 'specsquad-Heavy', 'specsquad_heavy', 'xspecsquad-heavy', 'specsquad-' + 'a'.repeat(41), 'Specsquad-heavy', 'specsquad-../x'];
    for (const [i, t] of types.entries()) await writeRun(sub, `bad${i}`, t, body());
    await writeRun(sub, 'n1', undefined as unknown as string, body(), JSON.stringify({ agentType: 7 }));
    await writeRun(sub, 'n2', 'x', body(), JSON.stringify({}));
    await writeRun(sub, 'n3', 'x', body(), '{broken');
    await writeRun(sub, 'ok1', 'specsquad-heavy', body());
    await writeRun(sub, 'ok2', 'specsquad-' + 'a'.repeat(40), body());
    await writeRun(sub, 'ok3', 'specsquad-reviewer', body());
    const runs = await scanSubagentRuns(root);
    expect(runs.map((r) => r.agentType).sort()).toEqual(['specsquad-' + 'a'.repeat(40), 'specsquad-heavy', 'specsquad-reviewer'].sort());
  });

  it('skips a meta file with no jsonl next to it, and a jsonl with no meta', async () => {
    const root = await tmp();
    const sub = path.join(root, 's1', 'subagents');
    await writeRun(sub, 'lonely-meta', 'specsquad-light', undefined);
    await writeRun(sub, 'lonely-jsonl', 'x', body(), undefined);
    await writeRun(sub, 'both', 'specsquad-light', body());
    const runs = await scanSubagentRuns(root);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.file).toContain('agent-both.jsonl');
  });

  it('skips unusable transcripts (no assistant rows, empty, garbage) without failing the scan', async () => {
    const root = await tmp();
    const sub = path.join(root, 's1', 'subagents');
    await writeRun(sub, 'e', 'specsquad-light', '');
    await writeRun(sub, 'g', 'specsquad-light', '\u0000\u0001 not json at all');
    await writeRun(sub, 'p', 'specsquad-light', transcript('prompt only', []));
    await writeRun(sub, 'ok', 'specsquad-light', body());
    expect(await scanSubagentRuns(root)).toHaveLength(1);
  });

  it('skips a jsonl over the size cap without reading it', async () => {
    const root = await tmp();
    const sub = path.join(root, 's1', 'subagents');
    await writeRun(sub, 'big', 'specsquad-light', undefined);
    const fh = await open(path.join(sub, 'agent-big.jsonl'), 'w');
    await fh.truncate(51 * 1024 * 1024);
    await fh.close();
    await writeRun(sub, 'ok', 'specsquad-light', body());
    const runs = await scanSubagentRuns(root);
    expect(runs.map((r) => path.basename(r.file))).toEqual(['agent-ok.jsonl']);
  });

  it('skips a directory named *.jsonl', async () => {
    const root = await tmp();
    const sub = path.join(root, 's1', 'subagents');
    await writeRun(sub, 'd', 'specsquad-light', undefined);
    await mkdir(path.join(sub, 'agent-d.jsonl'));
    expect(await scanSubagentRuns(root)).toEqual([]);
  });

  it('does not follow a symlinked jsonl', async (ctx) => {
    const root = await tmp();
    const outside = await tmp();
    await writeFile(path.join(outside, 'secret.jsonl'), body('specsquad-run:aaaabbbbcccc'));
    const sub = path.join(root, 's1', 'subagents');
    await writeRun(sub, 'ln', 'specsquad-light', undefined);
    try {
      await symlink(path.join(outside, 'secret.jsonl'), path.join(sub, 'agent-ln.jsonl'), 'file');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM' || (e as NodeJS.ErrnoException).code === 'EACCES') return ctx.skip();
      throw e;
    }
    expect(await scanSubagentRuns(root)).toEqual([]);
  });

  it('does not follow a symlinked session directory', async (ctx) => {
    const root = await tmp();
    const outside = await tmp();
    await writeRun(path.join(outside, 'subagents'), '1', 'specsquad-light', body());
    try {
      await symlink(outside, path.join(root, 'linked-session'), 'junction');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM' || (e as NodeJS.ErrnoException).code === 'EACCES') return ctx.skip();
      throw e;
    }
    expect(await scanSubagentRuns(root)).toEqual([]);
  });

  it('scans several sessions, sorts by start time, and reports session-relative paths only', async () => {
    const root = await tmp();
    await writeRun(path.join(root, 'sB', 'subagents'), '2', 'specsquad-light', transcript('p', [{ id: 'a', output: 1 }], '2026-12-06T12:00:00Z'));
    await writeRun(path.join(root, 'sA', 'subagents'), '1', 'specsquad-heavy', transcript('p', [{ id: 'a', output: 1 }], '2026-12-06T09:00:00Z'));
    const runs = await scanSubagentRuns(root);
    expect(runs.map((r) => r.tier)).toEqual(['heavy', 'light']);
    for (const r of runs) {
      expect(path.isAbsolute(r.file)).toBe(false);
      expect(r.file).not.toContain(root);
    }
  });
});

// ---------------------------------------------------------------- findTranscriptsDir / encodeProjectPath

describe('findTranscriptsDir', () => {
  const saved = process.env.CLAUDE_CONFIG_DIR;
  afterEach(() => {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  });

  it('encodes every non-alphanumeric character as "-"', () => {
    expect(encodeProjectPath(path.resolve('/a b/c_d.e'))).toMatch(/a-b-c-d-e$/);
    expect(encodeProjectPath(process.cwd())).toMatch(/^[A-Za-z0-9-]+$/);
  });

  it.runIf(process.platform === 'win32')('matches the folder names Claude Code really uses on Windows', () => {
    expect(encodeProjectPath('D:\\AXTools\\auto-pilot')).toBe('D--AXTools-auto-pilot');
    expect(encodeProjectPath('D:\\AXTools\\JX - JumpBox Explorer')).toBe('D--AXTools-JX---JumpBox-Explorer');
  });

  it('uses CLAUDE_CONFIG_DIR, then home/.claude; undefined when nothing matches', async () => {
    const repo = await repoCopy();
    const home = await tmp('qa3-home-');
    const cfg = await tmp('qa3-cfg-');
    delete process.env.CLAUDE_CONFIG_DIR;
    expect(await findTranscriptsDir(repo, { home })).toBeUndefined();

    const viaHome = path.join(home, '.claude', 'projects', encodeProjectPath(repo));
    await mkdir(viaHome, { recursive: true });
    expect(await findTranscriptsDir(repo, { home })).toBe(viaHome);

    process.env.CLAUDE_CONFIG_DIR = cfg;
    expect(await findTranscriptsDir(repo, { home })).toBeUndefined();
    const viaCfg = path.join(cfg, 'projects', encodeProjectPath(repo));
    await mkdir(viaCfg, { recursive: true });
    expect(await findTranscriptsDir(repo, { home })).toBe(viaCfg);
    expect(await findTranscriptsDir(repo, { home, configDir: home + path.sep + '.claude' })).toBe(viaHome);
  });

  it('an empty CLAUDE_CONFIG_DIR falls back to the home folder instead of a relative "projects" dir', async () => {
    const repo = await repoCopy();
    const home = await tmp('qa3-home-');
    const viaHome = path.join(home, '.claude', 'projects', encodeProjectPath(repo));
    await mkdir(viaHome, { recursive: true });
    process.env.CLAUDE_CONFIG_DIR = '';
    expect(await findTranscriptsDir(repo, { home })).toBe(viaHome);
  });

  it('finds the folder when the drive letter was recorded in the other case', async () => {
    const home = await tmp('qa3-home-');
    const root = path.resolve('/qa3-case/Proj');
    const enc = encodeProjectPath(root);
    const flipped = (enc[0] === enc[0]!.toLowerCase() ? enc[0]!.toUpperCase() : enc[0]!.toLowerCase()) + enc.slice(1);
    delete process.env.CLAUDE_CONFIG_DIR;
    const dir = path.join(home, '.claude', 'projects', flipped);
    await mkdir(dir, { recursive: true });
    const found = await findTranscriptsDir(root, { home });
    expect(found?.toLowerCase()).toBe(dir.toLowerCase());
  });

  it('ignores a plain file where the project folder should be', async () => {
    const repo = await repoCopy();
    const home = await tmp('qa3-home-');
    delete process.env.CLAUDE_CONFIG_DIR;
    await mkdir(path.join(home, '.claude', 'projects'), { recursive: true });
    await writeFile(path.join(home, '.claude', 'projects', encodeProjectPath(repo)), 'x');
    expect(await findTranscriptsDir(repo, { home })).toBeUndefined();
  });
});

// ---------------------------------------------------------------- costOf

describe('costOf', () => {
  const u = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 };
  it('cache prices default to the input price', () => {
    expect(costOf('claude-opus-5-5', u, { opus: { input: 2, output: 3 } })).toBeCloseTo(2 + 3 + 2 + 2);
    expect(costOf('claude-opus-5-5', u, { opus: { input: 2, output: 3, cache_write: 0, cache_read: 0 } })).toBeCloseTo(5);
  });
  it('zero usage costs 0, not undefined', () => {
    expect(costOf('claude-opus-5-5', { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, { opus: { input: 5, output: 5 } })).toBe(0);
  });
  it('empty prices object and unknown models give undefined', () => {
    expect(costOf('claude-opus-5-5', u, {})).toBeUndefined();
    expect(costOf('unknown', u, { opus: { input: 1, output: 1 } })).toBeUndefined();
  });
  it('names that exist on Object.prototype are not treated as prices', () => {
    for (const m of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) expect(costOf(m, u, { opus: { input: 1, output: 1 } }), m).toBeUndefined();
  });
});

// ---------------------------------------------------------------- dryRun

describe('dryRun edge cases', () => {
  const OVERRIDE_REMOVED = 'version: 1\ndefault: standard\ntiers:\n  standard: { model: sonnet, effort: medium }\n  light: { model: haiku, effort: low }\n';

  it('an override to a tier the candidate removes falls back to the default and is listed as changed', async () => {
    const repo = await repoCopy();
    const t = findTask(await loadProject(repo), 'refactor-core#1.2')!;
    await appendDecision(repo, { by: 't', kind: 'override', taskKey: t.key, tier: 'critical' });
    const p = await loadProject(repo);
    expect(findTask(p, 'refactor-core#1.2')!.routing).toMatchObject({ tier: 'critical', source: 'override' });
    const res = dryRun(p, parsePolicy(OVERRIDE_REMOVED).policy!);
    const c = res.changed.find((x) => x.ref === 'refactor-core#1.2')!;
    expect(c.from).toMatchObject({ tier: 'critical', source: 'override' });
    expect(c.to).toMatchObject({ tier: 'standard', source: 'default' });
  });

  it('overrides to tiers that survive are kept; a redefined tier model shows as a change within the same tier', async () => {
    const repo = await repoCopy();
    const t = findTask(await loadProject(repo), 'refactor-core#1.2')!;
    await appendDecision(repo, { by: 't', kind: 'override', taskKey: t.key, tier: 'heavy' });
    const p = await loadProject(repo);
    const candidate = parsePolicy(DEFAULT_POLICY_YAML.replace('heavy:    { model: opus,   effort: high }', 'heavy:    { model: sonnet, effort: high }')).policy!;
    const res = dryRun(p, candidate);
    const c = res.changed.find((x) => x.ref === 'refactor-core#1.2')!;
    expect(c.from).toMatchObject({ tier: 'heavy', model: 'opus', source: 'override' });
    expect(c.to).toMatchObject({ tier: 'heavy', model: 'sonnet', source: 'override' });
    // before/after tier counts do not move for a same-tier change
    expect(res.before).toEqual(res.after);
  });

  it('a [tier:x] hint for a tier the candidate lacks falls through to rules/default', async () => {
    const p = await loadProject(FIXTURE);
    expect(findTask(p, 'update-docs#1.2')!.routing).toMatchObject({ tier: 'standard', source: 'hint' });
    const res = dryRun(p, parsePolicy('version: 1\ndefault: light\ntiers:\n  light: { model: haiku, effort: low }\n').policy!);
    expect(res.changed.find((x) => x.ref === 'update-docs#1.2')!.to).toMatchObject({ tier: 'light', source: 'default' });
    // every open task collapses to light
    expect(res.after).toEqual({ light: res.openTasks });
  });

  it('counts only open tasks: no done tasks, no archived changes; before/after both sum to openTasks', async () => {
    const p = await loadProject(FIXTURE);
    const res = dryRun(p, p.policy);
    const open = p.changes.filter((c) => !c.archived).flatMap((c) => c.tasks).filter((t) => !t.done).length;
    expect(res.openTasks).toBe(open);
    const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
    expect(sum(res.before)).toBe(open);
    expect(sum(res.after)).toBe(open);
    expect(res.changed.some((c) => c.changeId === 'initial-setup')).toBe(false);
    expect(res.changed.some((c) => c.ref === 'add-auth#1.1')).toBe(false);
  });

  it('does not mutate the project', async () => {
    const p = await loadProject(FIXTURE);
    const snap = JSON.stringify({ c: p.changes, q: p.queue, o: [...p.decisions.overrides] });
    dryRun(p, parsePolicy(OVERRIDE_REMOVED).policy!);
    expect(JSON.stringify({ c: p.changes, q: p.queue, o: [...p.decisions.overrides] })).toBe(snap);
  });

  it('empty repo: nothing to re-score', async () => {
    const d = await tmp();
    const p = await loadProject(d);
    expect(dryRun(p, p.policy)).toEqual({ openTasks: 0, changed: [], before: {}, after: {} });
  });
});

// ---------------------------------------------------------------- buildUsageReport

describe('buildUsageReport', () => {
  const run = (over: Partial<SubagentRun> & { prompt?: string }): SubagentRun => ({
    file: 'f',
    agentType: 'specsquad-heavy',
    tier: 'heavy',
    model: 'claude-opus-5-5',
    usage: { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 },
    refs: [],
    ...over,
  });
  const PRICES = '\nprices:\n  opus: { input: 10, output: 50 }\n  haiku: { input: 1, output: 5 }\n';

  async function withPrices(): Promise<string> {
    const repo = await repoCopy();
    await mkdir(path.join(repo, '.specsquad'), { recursive: true });
    await writeFile(path.join(repo, '.specsquad/routing.yaml'), DEFAULT_POLICY_YAML + PRICES);
    return repo;
  }

  it('a runId whose task no longer exists falls back to a unique ref, else stays unlinked', async () => {
    const repo = await repoCopy();
    await appendDecision(repo, { by: 't', kind: 'run', taskKey: 'deadbeefdeadbeef', changeId: 'add-auth', tier: 'heavy', model: 'opus', runId: 'aaaabbbbcccc' });
    const p = await loadProject(repo);
    const rep = buildUsageReport(p, [run({ runId: 'aaaabbbbcccc', refs: ['update-docs#1.1'] }), run({ runId: 'aaaabbbbcccc' })], 'dir');
    expect(rep.runs[0]).toMatchObject({ ref: 'update-docs#1.1', linkedBy: 'ref' });
    expect(rep.runs[1]!.taskKey).toBeUndefined();
    expect(rep.unlinked).toBe(1);
    expect(rep.byTask).toHaveLength(1);
  });

  it('a task whose text was edited after the run is not linked by the stale runId', async () => {
    const repo = await repoCopy();
    const t = findTask(await loadProject(repo), 'add-auth#1.2')!;
    await appendDecision(repo, { by: 't', kind: 'run', taskKey: t.key, changeId: 'add-auth', tier: 'heavy', model: 'opus', runId: 'aaaabbbbcccc' });
    const f = path.join(repo, 'openspec/changes/add-auth/tasks.md');
    const { readFile } = await import('node:fs/promises');
    await writeFile(f, (await readFile(f, 'utf8')).replace('Implement password hashing', 'Implement password hashing with argon2'));
    const rep = buildUsageReport(await loadProject(repo), [run({ runId: 'aaaabbbbcccc' })], 'dir');
    expect(rep.runs[0]!.taskKey).toBeUndefined();
    expect(rep.unlinked).toBe(1);
    expect(rep.byTask).toEqual([]);
  });

  it('the runId wins over refs in the prompt', async () => {
    const repo = await repoCopy();
    const t = findTask(await loadProject(repo), 'add-auth#1.2')!;
    await appendDecision(repo, { by: 't', kind: 'run', taskKey: t.key, changeId: 'add-auth', tier: 'heavy', model: 'opus', runId: 'aaaabbbbcccc' });
    const rep = buildUsageReport(await loadProject(repo), [run({ runId: 'aaaabbbbcccc', refs: ['update-docs#1.1'] })], 'dir');
    expect(rep.runs[0]).toMatchObject({ ref: 'add-auth#1.2', linkedBy: 'runId' });
  });

  it('an unknown runId (no decisions record) uses the ref', async () => {
    const p = await loadProject(FIXTURE);
    const rep = buildUsageReport(p, [run({ runId: 'zzzzzzzzzzzz', refs: ['add-auth#1.3'] })], 'dir');
    expect(rep.runs[0]).toMatchObject({ ref: 'add-auth#1.3', linkedBy: 'ref' });
  });

  it('ambiguous refs (two different tasks) stay unlinked; the same task twice does not', async () => {
    const p = await loadProject(FIXTURE);
    const rep = buildUsageReport(
      p,
      [
        run({ refs: ['add-auth#1.2', 'update-docs#1.1'] }),
        run({ refs: ['add-auth#1.2', 'add-auth#1.2'] }),
        run({ refs: ['add-auth#1.2', 'nope#9'] }),
        run({ refs: ['nope#9'] }),
        run({ refs: ['initial-setup#1.1'] }),
        run({ refs: [] }),
      ],
      'dir',
    );
    expect(rep.runs.map((r) => r.ref)).toEqual([undefined, 'add-auth#1.2', 'add-auth#1.2', undefined, undefined, undefined]);
    expect(rep.unlinked).toBe(4);
  });

  it('adds up several runs of one task and sorts tasks by cost, then tokens', async () => {
    const repo = await withPrices();
    const p = await loadProject(repo);
    const rep = buildUsageReport(
      p,
      [
        run({ refs: ['add-auth#1.2'], usage: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } }),
        run({ refs: ['add-auth#1.2'], usage: { input: 0, output: 1_000_000, cacheRead: 0, cacheWrite: 0 } }),
        run({ refs: ['add-auth#1.2'], usage: { input: 5, output: 5, cacheRead: 5, cacheWrite: 5 } }),
        run({ refs: ['update-docs#1.1'], tier: 'light', agentType: 'specsquad-light', model: 'claude-haiku-5-5', usage: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0 } }),
      ],
      'dir',
    );
    expect(rep.byTask.map((t) => t.ref)).toEqual(['add-auth#1.2', 'update-docs#1.1']);
    const a = rep.byTask[0]!;
    expect(a.totals.runs).toBe(3);
    expect(a.totals.usage).toEqual({ input: 1_000_005, output: 1_000_005, cacheRead: 5, cacheWrite: 5 });
    expect(a.totals.tokens).toBe(1_000_005 + 1_000_005 + 10);
    expect(a.totals.cost).toBeCloseTo(10 + 50 + (5 * 10 + 5 * 50 + 5 * 10 + 5 * 10) / 1e6, 6);
    expect(rep.byTier.heavy!.runs).toBe(3);
    expect(rep.byTier.light!.runs).toBe(1);
    expect(rep.byTier.light!.cost).toBeCloseTo((100 * 1 + 100 * 5) / 1e6, 9);
    expect(a.tier).toBe('heavy');
    expect(rep.pricesConfigured).toBe(true);
  });

  it('without prices: tokens only, no cost keys, pricesConfigured false; empty prices also false', async () => {
    const p = await loadProject(FIXTURE);
    const rep = buildUsageReport(p, [run({ refs: ['add-auth#1.2'] })], 'dir');
    expect(rep.pricesConfigured).toBe(false);
    expect(rep.runs[0]).not.toHaveProperty('cost');
    expect(rep.byTier.heavy).not.toHaveProperty('cost');
    expect(rep.byTask[0]!.totals).not.toHaveProperty('cost');
    expect(JSON.stringify(rep)).not.toContain('null');

    const repo = await repoCopy();
    await mkdir(path.join(repo, '.specsquad'), { recursive: true });
    await writeFile(path.join(repo, '.specsquad/routing.yaml'), DEFAULT_POLICY_YAML + 'prices: {}\n');
    expect(buildUsageReport(await loadProject(repo), [], 'dir').pricesConfigured).toBe(false);
  });

  it('with prices for only some models: unpriced runs add no cost; a tier of only unpriced runs has none', async () => {
    const repo = await withPrices();
    const rep = buildUsageReport(
      await loadProject(repo),
      [run({ refs: ['add-auth#1.2'] }), run({ tier: 'standard', agentType: 'specsquad-standard', model: 'claude-sonnet-5-5', refs: ['add-auth#1.2'] })],
      'dir',
    );
    expect(rep.byTier.heavy!.cost).toBeGreaterThan(0);
    expect(rep.byTier.standard).not.toHaveProperty('cost');
    expect(rep.byTask[0]!.totals.cost).toBeCloseTo(rep.byTier.heavy!.cost!, 9);
  });

  it('belowOpusShare: absent without dispatches; counts non-Opus models; records without a model count as below', async () => {
    const repo = await repoCopy();
    expect(buildUsageReport(await loadProject(repo), [], 'dir').belowOpusShare).toBeUndefined();
    const t = findTask(await loadProject(repo), 'add-auth#1.2')!;
    for (const model of ['opus', 'claude-opus-5-5', 'haiku', undefined]) {
      await appendDecision(repo, { by: 't', kind: 'run', taskKey: t.key, changeId: 'add-auth', tier: 'heavy', ...(model ? { model } : {}) });
    }
    await appendDecision(repo, { by: 't', kind: 'override', taskKey: t.key, tier: 'light', model: 'haiku' });
    expect(buildUsageReport(await loadProject(repo), [], 'dir').belowOpusShare).toBe(0.5);
  });

  it('empty input gives an empty, well-formed report', async () => {
    const rep = buildUsageReport(await loadProject(FIXTURE), [], 'some/dir');
    expect(rep).toEqual({ transcriptsDir: 'some/dir', runs: [], byTier: {}, byTask: [], unlinked: 0, pricesConfigured: false });
  });

  it('works on a repo with no OpenSpec folder at all', async () => {
    const d = await tmp();
    const rep = buildUsageReport(await loadProject(d), [run({ refs: ['add-auth#1.2'] })], 'dir');
    expect(rep.unlinked).toBe(1);
  });

  it('a tier named like an Object.prototype member ("constructor") gets its own byTier entry', async () => {
    const p = await loadProject(FIXTURE);
    const r = run({ tier: 'constructor', agentType: 'specsquad-constructor', refs: ['add-auth#1.2'] });
    let rep: ReturnType<typeof buildUsageReport> | undefined;
    expect(() => (rep = buildUsageReport(p, [r], 'dir'))).not.toThrow();
    expect(Object.hasOwn(rep!.byTier, 'constructor')).toBe(true);
    expect(rep!.byTier['constructor']).toMatchObject({ runs: 1 });
    expect(Object.hasOwn(Object, 'runs')).toBe(false);
  });
});

// ---------------------------------------------------------------- formatting

describe('format', () => {
  it('formatDryRun: no changes, and the per-tier line', async () => {
    const p = await loadProject(FIXTURE);
    const text = formatDryRun(dryRun(p, p.policy));
    expect(text.split('\n')[0]).toBe('0 of 7 open task(s) would change');
    expect(text).toMatch(/open tasks per tier: .*standard \d+ -> \d+/);
  });

  it('formatDryRun: empty repo', async () => {
    const d = await tmp();
    const p = await loadProject(d);
    expect(formatDryRun(dryRun(p, p.policy)).split('\n')[0]).toBe('0 of 0 open task(s) would change');
  });

  it('formatUsageReport: with and without prices; top limit', async () => {
    const p = await loadProject(FIXTURE);
    const r = (refs: string[]): SubagentRun => ({ file: 'f', agentType: 'specsquad-heavy', tier: 'heavy', model: 'claude-opus-5-5', usage: { input: 2000, output: 0, cacheRead: 0, cacheWrite: 0 }, refs });
    const runs = [r(['add-auth#1.2']), r(['add-auth#1.3']), r(['update-docs#1.1']), r([])];
    const plain = formatUsageReport(buildUsageReport(p, runs, 'd'));
    expect(plain).toContain('4 SpecSquad subagent run(s), 1 not linked to a task');
    expect(plain).toContain('no prices in routing.yaml');
    expect(plain).not.toContain('$');
    expect(plain).toContain('2.0k tok');
    expect(formatUsageReport(buildUsageReport(p, runs, 'd'), 1).match(/add-auth#|update-docs#/g)).toHaveLength(1);

    const repo = await repoCopy();
    await mkdir(path.join(repo, '.specsquad'), { recursive: true });
    await writeFile(path.join(repo, '.specsquad/routing.yaml'), DEFAULT_POLICY_YAML + 'prices:\n  opus: { input: 1000, output: 0 }\n');
    const priced = formatUsageReport(buildUsageReport(await loadProject(repo), runs, 'd'));
    expect(priced).toContain('$2.00');
    expect(priced).not.toContain('no prices');
  });
});

// ---------------------------------------------------------------- policy prices schema + decisions runId

describe('policy prices schema', () => {
  const base = 'version: 1\ndefault: a\ntiers:\n  a: { model: haiku, effort: low }\n';
  const parse = (prices: string) => parsePolicy(base + prices);
  const errs = (prices: string) => parse(prices).issues.filter((i) => i.severity === 'error');

  it('accepts aliases, full ids with dots, and optional cache prices', () => {
    const r = parse('prices:\n  opus: { input: 15, output: 75 }\n  claude-sonnet-4.5: { input: 3, output: 15, cache_write: 3.75, cache_read: 0.3 }\n  haiku: { input: 0, output: 0 }\n');
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.policy!.prices!.opus).toEqual({ input: 15, output: 75 });
  });

  it('prices are optional', () => {
    expect(parse('').policy!.prices).toBeUndefined();
  });

  it('rejects negative numbers, with a path and a line number', () => {
    const e = errs('prices:\n  opus: { input: -1, output: 75 }\n');
    expect(e.length).toBeGreaterThan(0);
    expect(e[0]!.path).toContain('prices');
    expect(e[0]!.path).toContain('input');
    expect(e[0]!.line).toBe(6);
    expect(errs('prices:\n  opus: { input: 1, output: -0.01 }\n')[0]!.path).toContain('output');
    expect(errs('prices:\n  opus: { input: 1, output: 1, cache_read: -1 }\n')[0]!.path).toContain('cache_read');
    expect(errs('prices:\n  opus: { input: 1, output: 1, cache_write: -1 }\n')[0]!.path).toContain('cache_write');
  });

  it('rejects unknown keys inside a price entry (typo guard)', () => {
    const e = errs('prices:\n  opus: { input: 1, output: 1, cache_wirte: 3 }\n');
    expect(e).toHaveLength(1);
    expect(e[0]!.message.toLowerCase()).toMatch(/unrecognized|unknown/);
  });

  it('rejects missing input or output', () => {
    expect(errs('prices:\n  opus: { input: 1 }\n').length).toBeGreaterThan(0);
    expect(errs('prices:\n  opus: { output: 1 }\n').length).toBeGreaterThan(0);
    expect(errs('prices:\n  opus: {}\n').length).toBeGreaterThan(0);
  });

  it('rejects bad model-key names', () => {
    for (const key of ['Opus', '"-opus"', '".opus"', '"opus 4"', '"claude_opus"', '"opus/4"', '"' + 'a'.repeat(62) + '"', '""', '"opus:1"']) {
      const e = errs(`prices:\n  ${key}: { input: 1, output: 1 }\n`);
      expect(e.length, key).toBeGreaterThan(0);
    }
    expect(errs(`prices:\n  ${'a'.repeat(61)}: { input: 1, output: 1 }\n`)).toEqual([]);
  });

  it('a "__proto__" price key is dropped without polluting anything', () => {
    const r = parse(['prices:', '  "__proto__": { input: 1, output: 1 }', ''].join('\n'));
    expect(Object.keys(r.policy?.prices ?? {})).toEqual([]);
    expect(({} as Record<string, unknown>)['input']).toBeUndefined();
  });

  it('rejects non-numeric, NaN, infinite and absurd values', () => {
    for (const v of ['"5"', '.nan', '.inf', '-.inf', 'null', '10001', '1e9', 'true']) {
      expect(errs(`prices:\n  opus: { input: ${v}, output: 1 }\n`).length, v).toBeGreaterThan(0);
    }
    expect(errs('prices:\n  opus: { input: 10000, output: 0.000001 }\n')).toEqual([]);
  });

  it('rejects prices of the wrong shape', () => {
    for (const v of ['[]', '[opus]', '5', '"x"', 'null', '', '{ opus: 5 }', '{ opus: [1, 2] }']) {
      expect(errs(`prices: ${v}\n`).length, v).toBeGreaterThan(0);
    }
  });

  it('a duplicate price key is a YAML error', () => {
    expect(errs('prices:\n  opus: { input: 1, output: 1 }\n  opus: { input: 2, output: 2 }\n').length).toBeGreaterThan(0);
  });

  it('a price entry named like an Object.prototype member is just a key, and does not leak into costOf', () => {
    const r = parse('prices:\n  constructor: { input: 1, output: 1 }\n');
    expect(r.policy).toBeDefined();
    const u = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };
    expect(costOf('claude-opus-5-5', u, r.policy!.prices)).toBeUndefined();
    expect(costOf('constructor', u, r.policy!.prices)).toBeCloseTo(1);
  });
});

describe('decisions runId', () => {
  it('appendDecision rejects malformed runIds and writes nothing', async () => {
    const repo = await repoCopy();
    for (const runId of ['short', 'UPPERCASE1234', 'has:colon1234', 'a'.repeat(33), '']) {
      await expect(appendDecision(repo, { by: 't', kind: 'run', taskKey: 'k', runId }), runId).rejects.toThrow();
    }
    expect((await readDecisions(repo)).records).toEqual([]);
  });

  it('a hand-written run line with a bad runId is ignored with a warning, others survive', async () => {
    const repo = await repoCopy();
    await mkdir(path.join(repo, '.specsquad'), { recursive: true });
    const good = { ts: '2026-12-06T10:00:00Z', by: 'a', kind: 'run', taskKey: 'k', runId: 'aaaabbbbcccc' };
    const bad = { ...good, runId: 'BAD' };
    await writeFile(path.join(repo, '.specsquad/decisions.jsonl'), [good, bad, good].map((r) => JSON.stringify(r)).join('\r\n') + '\r\n');
    const d = await readDecisions(repo);
    expect(d.records).toHaveLength(2);
    expect(d.warnings).toHaveLength(1);
    expect(d.warnings[0]).toMatchObject({ file: '.specsquad/decisions.jsonl', line: 2 });
  });

  it('old records without runId still load', async () => {
    const repo = await repoCopy();
    await appendDecision(repo, { by: 't', kind: 'run', taskKey: 'k' });
    expect((await readDecisions(repo)).records[0]!.runId).toBeUndefined();
  });

  it('newRunId is 12 lowercase hex, unique, and accepted by the schema and the marker regex', async () => {
    const ids = new Set(Array.from({ length: 500 }, () => newRunId()));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(id).toMatch(/^[a-f0-9]{12}$/);
    const repo = await repoCopy();
    const rec = await appendDecision(repo, { by: 't', kind: 'run', taskKey: 'k', runId: [...ids][0]! });
    expect(rec.runId).toBe([...ids][0]);
  });
});
