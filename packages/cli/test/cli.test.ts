import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cp, readFile, readdir, rm, writeFile, mkdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempReal } from '@test/tmp';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function tmpCopy(): Promise<string> {
  const d = await mkdtempReal('specsquad-cli-');
  dirs.push(d);
  await cp(FIXTURE, d, { recursive: true });
  return d;
}

async function emptyDir(): Promise<string> {
  const d = await mkdtempReal('specsquad-cli-empty-');
  dirs.push(d);
  return d;
}

function sq(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--cwd', cwd], { encoding: 'utf8', env: { ...process.env, USER: 'tester', USERNAME: 'tester' } });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}

async function snapshot(root: string): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  async function walk(dir: string) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else m.set(path.relative(root, p).split(path.sep).join('/'), createHash('sha1').update(await readFile(p)).digest('hex'));
    }
  }
  await walk(root);
  return m;
}

/**
 * --cwd is supplied by whoever runs the command, so it gets the same check as a
 * write target. Before this, `validate` reported happily on \\?\C:\repo
 * (exit 0) because it reads the policy without going through loadProject.
 */
describe('a --cwd the write path would refuse', () => {
  const bad = process.platform === 'win32' ? '\\\\?\\C:\\repo' : '//?/C:/repo';

  it('is refused by every command that reads the repo', () => {
    for (const cmd of ['validate', 'gen-agents', 'list', 'next']) {
      const r = sq(bad, cmd);
      expect(r.code, cmd).toBe(1);
      expect(r.err, cmd).toMatch(/specsquad:/);
    }
  });

  it('still prints usage, which reads nothing', () => {
    const r = sq(bad, 'help');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/specsquad/);
  });
});

describe('cli basics', () => {
  it('no command prints help and exits 2', () => {
    const r = spawnSync(process.execPath, [CLI], { encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('Usage: specsquad');
  });
  it('--help and help exit 0', () => {
    expect(spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' }).status).toBe(0);
    expect(spawnSync(process.execPath, [CLI, 'help'], { encoding: 'utf8' }).status).toBe(0);
  });
  it('unknown command and unknown flag exit 2', async () => {
    const d = await tmpCopy();
    const a = sq(d, 'frobnicate');
    expect(a.code).toBe(2);
    expect(a.err).toContain('unknown command');
    const b = sq(d, 'list', '--bogus');
    expect(b.code).toBe(2);
  });
});

describe('validate', () => {
  it('uses the builtin policy when no file exists', async () => {
    const d = await tmpCopy();
    const r = sq(d, 'validate', '--json');
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ ok: true, source: 'builtin', issues: [] });
  });
  it('human output mentions built-in default', async () => {
    const d = await tmpCopy();
    expect(sq(d, 'validate').out).toContain('built-in default');
  });
  it('invalid policy exits 1 with issues', async () => {
    const d = await tmpCopy();
    await mkdir(path.join(d, '.specsquad'));
    await writeFile(path.join(d, '.specsquad/routing.yaml'), 'version: 1\ndefault: nope\ntiers:\n  a: { model: haiku, effort: low }\n');
    const r = sq(d, 'validate', '--json');
    expect(r.code).toBe(1);
    const j = r.json();
    expect(j.ok).toBe(false);
    expect(j.source).toBe('file');
    expect(j.issues[0]).toMatchObject({ path: 'default', severity: 'error' });
  });
  it('warnings do not fail validation', async () => {
    const d = await tmpCopy();
    await mkdir(path.join(d, '.specsquad'));
    await writeFile(path.join(d, '.specsquad/routing.yaml'), 'version: 1\ndefault: a\ntiers:\n  a: { model: inherit, effort: max }\n');
    const r = sq(d, 'validate', '--json');
    expect(r.code).toBe(0);
    expect(r.json().issues.map((i: { severity: string }) => i.severity)).toEqual(['warning', 'warning']);
  });
  it('other commands fail with exit 1 on an invalid policy', async () => {
    const d = await tmpCopy();
    await mkdir(path.join(d, '.specsquad'));
    await writeFile(path.join(d, '.specsquad/routing.yaml'), 'version: 2\n');
    for (const cmd of ['list', 'next', 'gen-agents']) {
      const r = sq(d, cmd);
      expect(r.code, cmd).toBe(1);
      expect(r.err).toContain('routing policy is invalid');
    }
  });
});

describe('init', () => {
  it('writes the policy, then refuses to overwrite without --force', async () => {
    const d = await tmpCopy();
    const a = sq(d, 'init', '--json');
    expect(a.code).toBe(0);
    expect(a.json()).toEqual({ written: '.specsquad/routing.yaml' });
    const content = await readFile(path.join(d, '.specsquad/routing.yaml'), 'utf8');
    await writeFile(path.join(d, '.specsquad/routing.yaml'), content + '# mine\n');
    const b = sq(d, 'init');
    expect(b.code).toBe(2);
    expect(b.err).toContain('--force');
    expect(await readFile(path.join(d, '.specsquad/routing.yaml'), 'utf8')).toContain('# mine');
    const c = sq(d, 'init', '--force');
    expect(c.code).toBe(0);
    expect(await readFile(path.join(d, '.specsquad/routing.yaml'), 'utf8')).not.toContain('# mine');
    expect(sq(d, 'validate').code).toBe(0);
  });
  it('works in a directory with no openspec folder', async () => {
    const d = await emptyDir();
    expect(sq(d, 'init').code).toBe(0);
    expect((await stat(path.join(d, '.specsquad/routing.yaml'))).isFile()).toBe(true);
  });
});

describe('list', () => {
  it('--json shape', async () => {
    const d = await tmpCopy();
    const r = sq(d, 'list', '--json');
    expect(r.code).toBe(0);
    const j = r.json();
    expect(Object.keys(j).sort()).toEqual(['changes', 'orphans', 'warnings']);
    // sorted by status order then id
    expect(j.changes.map((c: { id: string; status: string }) => `${c.status}:${c.id}`)).toEqual([
      'in_progress:add-auth',
      'ready:refactor-core',
      'ready:update-docs',
      'proposed:idea-only',
      'archived:initial-setup',
    ]);
    const add = j.changes[0];
    expect(add).toMatchObject({ done: 1, total: 4 });
    expect(add.tasks[2]).toMatchObject({ number: '1.3', tier: 'critical', model: 'opus', effort: 'xhigh', source: 'rule', agent: 'specsquad-critical' });
    expect(add.tasks[2].routing).toBeUndefined();
    expect(typeof add.tasks[2].key).toBe('string');
  });
  it('human output', async () => {
    const d = await tmpCopy();
    const r = sq(d, 'list');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/in_progress\s+add-auth\s+\(1\/4\)/);
    expect(r.out).toContain('[ ] 1.3');
    expect(r.out).toContain('archived    initial-setup');
  });
  it('empty repo: exit 0, empty list, warning', async () => {
    const d = await emptyDir();
    const j = sq(d, 'list', '--json').json();
    expect(j.changes).toEqual([]);
    expect(j.warnings[0].message).toContain('no openspec/');
    expect(sq(d, 'list').out).toContain('no OpenSpec changes found');
  });
});

describe('next', () => {
  it('--json returns the single next task', async () => {
    const d = await tmpCopy();
    const r = sq(d, 'next', '--json');
    expect(r.code).toBe(0);
    const j = r.json();
    expect(j).toMatchObject({ rank: 1, changeId: 'add-auth', number: '1.2', tier: 'heavy', agent: 'specsquad-heavy' });
    expect(j.queueReason).toContain('continues in-progress');
  });
  it('--all returns the queue as an array', async () => {
    const d = await tmpCopy();
    const j = sq(d, 'next', '--all', '--json').json();
    expect(j.map((e: { changeId: string; number: string }) => `${e.changeId}#${e.number}`)).toEqual(['add-auth#1.2', 'refactor-core#1.1', 'update-docs#1.1']);
    expect(j.map((e: { rank: number }) => e.rank)).toEqual([1, 2, 3]);
  });
  it('nothing to do: json null, exit 0', async () => {
    const d = await emptyDir();
    const r = sq(d, 'next', '--json');
    expect(r.code).toBe(0);
    expect(r.json()).toBeNull();
    expect(sq(d, 'next').out).toContain('nothing to do');
    expect(sq(d, 'next', '--all', '--json').json()).toEqual([]);
  });
  it('human output', async () => {
    const d = await tmpCopy();
    const r = sq(d, 'next');
    expect(r.out).toContain('1. add-auth#1.2');
    expect(r.out).toContain('@specsquad-heavy');
  });
});

describe('explain', () => {
  it('by change#number, by key, by unique prefix', async () => {
    const d = await tmpCopy();
    const a = sq(d, 'explain', 'add-auth#1.3', '--json');
    expect(a.code).toBe(0);
    const j = a.json();
    expect(j).toMatchObject({ tier: 'critical', source: 'rule', changeId: 'add-auth', number: '1.3' });
    expect(j.reason).toContain('auth');
    expect(sq(d, 'explain', j.key, '--json').json().key).toBe(j.key);
    expect(sq(d, 'explain', j.key.slice(0, j.key.length - 2), '--json').json().key).toBe(j.key);
    expect(sq(d, 'explain', 'add-auth#1.3').out).toContain('why:');
  });
  it('usage errors exit 2: missing, unknown, ambiguous prefix', async () => {
    const d = await tmpCopy();
    expect(sq(d, 'explain').code).toBe(2);
    expect(sq(d, 'explain', 'nope#9.9').code).toBe(2);
    expect(sq(d, 'explain', 'add-auth').code).toBe(2); // matches several tasks
    expect(sq(d, 'explain', 'add-auth#1.3').code).toBe(0);
  });
  it('cannot find tasks in archived changes by number', async () => {
    const d = await tmpCopy();
    expect(sq(d, 'explain', 'initial-setup#1.1').code).toBe(2);
  });
});

describe('gen-agents', () => {
  it('--dry-run writes nothing, real run writes, second run unchanged', async () => {
    const d = await tmpCopy();
    const dry = sq(d, 'gen-agents', '--dry-run', '--json');
    expect(dry.code).toBe(0);
    expect(dry.json().written).toHaveLength(5);
    await expect(stat(path.join(d, '.claude'))).rejects.toThrow();
    const real = sq(d, 'gen-agents', '--json');
    expect(real.json()).toMatchObject({ removed: [], unchanged: [] });
    expect((await readdir(path.join(d, '.claude/agents'))).sort()).toEqual(
      ['critical', 'heavy', 'light', 'reviewer', 'standard'].map((t) => `specsquad-${t}.md`),
    );
    const again = sq(d, 'gen-agents', '--json').json();
    expect(again.written).toEqual([]);
    expect(again.unchanged).toHaveLength(5);
    expect(sq(d, 'gen-agents').out).toContain('unchanged');
  });
  it('removes stale generated agents when a tier is dropped', async () => {
    const d = await tmpCopy();
    sq(d, 'gen-agents');
    await mkdir(path.join(d, '.specsquad'), { recursive: true });
    await writeFile(path.join(d, '.specsquad/routing.yaml'), 'version: 1\ndefault: standard\ntiers:\n  standard: { model: sonnet, effort: medium }\n');
    const j = sq(d, 'gen-agents', '--json').json();
    expect(j.removed.sort()).toEqual(['.claude/agents/specsquad-critical.md', '.claude/agents/specsquad-heavy.md', '.claude/agents/specsquad-light.md', '.claude/agents/specsquad-reviewer.md']);
  });
  it('refuses to clobber a hand-written specsquad-*.md (exit 1) and leaves it intact', async () => {
    const d = await tmpCopy();
    await mkdir(path.join(d, '.claude/agents'), { recursive: true });
    await writeFile(path.join(d, '.claude/agents/specsquad-light.md'), 'mine');
    const r = sq(d, 'gen-agents');
    expect(r.code).toBe(1);
    expect(await readFile(path.join(d, '.claude/agents/specsquad-light.md'), 'utf8')).toBe('mine');
  });
});

describe('override / clear / record', () => {
  it('override pins a tier, shows in list/explain, clear reverts', async () => {
    const d = await tmpCopy();
    const o = sq(d, 'override', 'refactor-core#1.2', 'light', '--by', 'alice', '--json');
    expect(o.code).toBe(0);
    expect(o.json()).toMatchObject({ kind: 'override', tier: 'light', by: 'alice', changeId: 'refactor-core' });
    expect(sq(d, 'explain', 'refactor-core#1.2', '--json').json()).toMatchObject({ tier: 'light', source: 'override' });
    const line = (await readFile(path.join(d, '.specsquad/decisions.jsonl'), 'utf8')).trim().split('\n');
    expect(line).toHaveLength(1);
    expect(JSON.parse(line[0]!).reason).toBe('was standard via default');
    const c = sq(d, 'clear', 'refactor-core#1.2', '--json');
    expect(c.code).toBe(0);
    expect(c.json()).toMatchObject({ kind: 'clear' });
    expect(sq(d, 'explain', 'refactor-core#1.2', '--json').json().source).toBe('default');
  });
  it('override with unknown tier exits 2 and writes nothing', async () => {
    const d = await tmpCopy();
    const r = sq(d, 'override', 'refactor-core#1.2', 'ultra');
    expect(r.code).toBe(2);
    expect(r.err).toContain('tier must be one of');
    await expect(stat(path.join(d, '.specsquad/decisions.jsonl'))).rejects.toThrow();
  });
  it('override with missing tier or task exits 2', async () => {
    const d = await tmpCopy();
    expect(sq(d, 'override', 'refactor-core#1.2').code).toBe(2);
    expect(sq(d, 'override').code).toBe(2);
    expect(sq(d, 'clear').code).toBe(2);
    expect(sq(d, 'record').code).toBe(2);
  });
  it('tier names like "constructor"/"__proto__" are not accepted as tiers', async () => {
    const d = await tmpCopy();
    expect(sq(d, 'override', 'refactor-core#1.2', 'constructor').code).toBe(2);
    expect(sq(d, 'override', 'refactor-core#1.2', '__proto__').code).toBe(2);
    expect(sq(d, 'override', 'refactor-core#1.2', 'toString').code).toBe(2);
  });
  it('--by is truncated to 100 chars', async () => {
    const d = await tmpCopy();
    const j = sq(d, 'override', 'refactor-core#1.2', 'light', '--by', 'x'.repeat(500), '--json').json();
    expect(j.by).toHaveLength(100);
  });
  it('record logs a run with the routing', async () => {
    const d = await tmpCopy();
    const r = sq(d, 'record', 'add-auth#1.3', '--json');
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ kind: 'run', tier: 'critical', model: 'opus', effort: 'xhigh', source: 'rule', by: 'tester' });
    expect(sq(d, 'record', 'add-auth#1.3').out).toContain('recorded run');
  });
  it('orphaned override (task text edited) is reported by list', async () => {
    const d = await tmpCopy();
    sq(d, 'override', 'refactor-core#1.2', 'light');
    const f = path.join(d, 'openspec/changes/refactor-core/tasks.md');
    await writeFile(f, (await readFile(f, 'utf8')).replace('Update imports', 'Fix all imports'));
    const j = sq(d, 'list', '--json').json();
    expect(j.orphans).toHaveLength(1);
    expect(j.orphans[0].problem).toContain('no longer exists');
    expect(sq(d, 'list').out).toContain('warning: override');
  });
  it('override pointing at a tier removed from the policy is an orphan and falls back', async () => {
    const d = await tmpCopy();
    sq(d, 'override', 'refactor-core#1.2', 'critical');
    await writeFile(path.join(d, '.specsquad/routing.yaml'), 'version: 1\ndefault: standard\ntiers:\n  standard: { model: sonnet, effort: medium }\n');
    const j = sq(d, 'list', '--json').json();
    expect(j.orphans[0].problem).toContain('not in the policy');
    expect(sq(d, 'explain', 'refactor-core#1.2', '--json').json().source).toBe('default');
  });
  it('non-JSON line in decisions.jsonl yields a warning but commands still work', async () => {
    const d = await tmpCopy();
    await mkdir(path.join(d, '.specsquad'));
    await writeFile(path.join(d, '.specsquad/decisions.jsonl'), '<<<<<<< HEAD\n');
    const r = sq(d, 'list', '--json');
    expect(r.code).toBe(0);
    expect(r.json().warnings.some((w: { file: string; line: number }) => w.file === '.specsquad/decisions.jsonl' && w.line === 1)).toBe(true);
  });
});

describe('complete', () => {
  /** Record a run and return the runId the command printed. */
  const startRun = (d: string, ref: string): string => {
    const r = sq(d, 'record', ref, '--json');
    expect(r.code).toBe(0);
    return r.json().runId as string;
  };

  it('records a completion against a run, giving the task a duration', async () => {
    const d = await tmpCopy();
    const runId = startRun(d, 'add-auth#1.1');
    const r = sq(d, 'complete', runId, 'pass', '--json');
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ kind: 'completed', runId, outcome: 'pass' });
    // The log now holds both halves, which is what a duration is made of.
    const log = await readFile(path.join(d, '.specsquad/decisions.jsonl'), 'utf8');
    const kinds = log.split('\n').filter(Boolean).map((l) => JSON.parse(l).kind);
    expect(kinds).toEqual(['run', 'completed']);
  });

  it('refuses a run id nobody recorded', async () => {
    const d = await tmpCopy();
    const r = sq(d, 'complete', 'abcdefgh', 'pass');
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/no recorded run/);
  });

  it('refuses to complete the same run twice', async () => {
    const d = await tmpCopy();
    const runId = startRun(d, 'add-auth#1.1');
    expect(sq(d, 'complete', runId, 'pass').code).toBe(0);
    const again = sq(d, 'complete', runId, 'fail');
    expect(again.code).not.toBe(0);
    expect(again.err).toMatch(/already completed/);
  });

  it('refuses a malformed run id or a bad outcome', async () => {
    const d = await tmpCopy();
    const runId = startRun(d, 'add-auth#1.1');
    expect(sq(d, 'complete', '../../etc/passwd', 'pass').code).not.toBe(0);
    expect(sq(d, 'complete', 'SHORT', 'pass').code).not.toBe(0);
    expect(sq(d, 'complete').code).not.toBe(0);
    expect(sq(d, 'complete', runId, 'maybe').code).not.toBe(0);
    expect(sq(d, 'complete', runId).code).not.toBe(0);
  });

  it('is listed in the help', async () => {
    const d = await tmpCopy();
    expect(sq(d, 'help').out).toMatch(/complete <runId> pass\|fail/);
  });
});

describe('review', () => {
  async function allDone(d: string) {
    const f = path.join(d, 'openspec/changes/add-auth/tasks.md');
    await writeFile(f, (await readFile(f, 'utf8')).replace(/\[ \]/g, '[x]'));
  }
  const statusOf = (d: string, id: string) =>
    (sq(d, 'list', '--json').json().changes as { id: string; status: string }[]).find((c) => c.id === id)!.status;

  it('review -> pass -> done; fail -> back to review', async () => {
    const d = await tmpCopy();
    await allDone(d);
    expect(statusOf(d, 'add-auth')).toBe('review');
    const r = sq(d, 'review', 'add-auth', 'pass', '--json');
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ kind: 'review', changeId: 'add-auth', outcome: 'pass' });
    expect(statusOf(d, 'add-auth')).toBe('done');
    expect(sq(d, 'review', 'add-auth', 'fail').code).toBe(0);
    expect(statusOf(d, 'add-auth')).toBe('review');
  });
  it('a change in review is not offered by next', async () => {
    const d = await tmpCopy();
    await allDone(d);
    const q = sq(d, 'next', '--all', '--json').json() as { changeId: string }[];
    expect(q.some((e) => e.changeId === 'add-auth')).toBe(false);
  });
  it('usage errors exit 2: unknown change, archived change, bad outcome', async () => {
    const d = await tmpCopy();
    expect(sq(d, 'review', 'nope', 'pass').code).toBe(2);
    expect(sq(d, 'review', 'initial-setup', 'pass').code).toBe(2);
    expect(sq(d, 'review', 'add-auth', 'maybe').code).toBe(2);
    expect(sq(d, 'review', 'add-auth').code).toBe(2);
    expect(sq(d, 'review').code).toBe(2);
  });
});

describe('safety: writes stay inside .specsquad/ and .claude/agents/specsquad-*.md', () => {
  it('no other file changes across every write command', async () => {
    const d = await tmpCopy();
    const before = await snapshot(d);
    const f = path.join(d, 'openspec/changes/add-auth/tasks.md');
    // not a CLI write; only used to put add-auth into review so `review` has meaning.
    await writeFile(f, (await readFile(f, 'utf8')).replace(/\[ \]/g, '[x]'));
    const before2 = await snapshot(d);
    const cmds: string[][] = [
      ['init'],
      ['init', '--force'],
      ['gen-agents'],
      ['gen-agents', '--dry-run'],
      ['override', 'refactor-core#1.2', 'light'],
      ['clear', 'refactor-core#1.2'],
      ['record', 'refactor-core#1.1'],
      ['review', 'add-auth', 'pass'],
      ['validate'],
      ['list'],
      ['next', '--all'],
      ['explain', 'add-auth#1.3'],
    ];
    for (const c of cmds) expect(sq(d, ...c).code, c.join(' ')).toBe(0);
    const after = await snapshot(d);
    const allowed = (p: string) => p.startsWith('.specsquad/') || /^\.claude\/agents\/specsquad-[a-z0-9-]+\.md$/.test(p);
    const changed: string[] = [];
    for (const [p, h] of after) if (before2.get(p) !== h) changed.push(p);
    for (const p of before2.keys()) if (!after.has(p)) changed.push(p);
    expect(changed.filter((p) => !allowed(p))).toEqual([]);
    expect(changed.length).toBeGreaterThan(0);
    expect(before.size).toBeGreaterThan(0);
    // no leftover temp files
    expect([...after.keys()].filter((p) => p.endsWith('.tmp'))).toEqual([]);
  });

  it('read-only commands create nothing at all', async () => {
    const d = await tmpCopy();
    const before = await snapshot(d);
    for (const c of [['validate'], ['list'], ['next'], ['explain', 'add-auth#1.3'], ['gen-agents', '--dry-run']]) sq(d, ...c);
    expect(await snapshot(d)).toEqual(before);
  });
});
