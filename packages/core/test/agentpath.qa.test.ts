/**
 * QA for the planAgents "only ENOENT means missing" fix.
 * Covers: directory at an agent path, no partial writes, missing-vs-unreadable error codes
 * (ENOENT / ENOTDIR / EACCES / EPERM / EISDIR), the stale scan's fail-closed behaviour.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as nodeFs } from 'node:fs';
import { cp, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateAgents, parsePolicy, planAgents, DEFAULT_POLICY_YAML, GENERATED_MARKER } from '@specsquad/core';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic', import.meta.url));
const policy = () => parsePolicy(DEFAULT_POLICY_YAML).policy!;
const TIERS = ['critical', 'heavy', 'light', 'reviewer', 'standard'];
const rel = (t: string) => `.claude/agents/specsquad-${t}.md`;

const cleanup: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanup.length) await rm(cleanup.pop()!, { recursive: true, force: true });
});
async function copyFixture(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), 'specsquad-agentpath-'));
  cleanup.push(d);
  await cp(FIXTURE, d, { recursive: true });
  return d;
}
async function snapshot(root: string): Promise<Record<string, string>> {
  const m: Record<string, string> = {};
  async function walk(dir: string) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      const r = path.relative(root, p).split(path.sep).join('/');
      if (e.isDirectory()) {
        m[r + '/'] = '<dir>';
        await walk(p);
      } else m[r] = createHash('sha1').update(await readFile(p)).digest('hex');
    }
  }
  await walk(root);
  return m;
}
/** Make readFile of one agent path fail with the given errno code; everything else is real. */
function failReadOf(suffix: string, code: string | undefined) {
  const real = nodeFs.readFile.bind(nodeFs);
  return vi.spyOn(nodeFs, 'readFile').mockImplementation((async (p: any, ...rest: any[]) => {
    if (String(p).replace(/\\/g, '/').endsWith(suffix)) {
      throw Object.assign(new Error(`mock ${code}`), code === undefined ? {} : { code });
    }
    return (real as any)(p, ...rest);
  }) as any);
}

describe('planAgents: directory at an agent path', () => {
  it.each(TIERS)('a directory at specsquad-%s.md makes planAgents throw "cannot be read", naming the path and a remedy', async (t) => {
    const root = await copyFixture();
    await mkdir(path.join(root, rel(t)), { recursive: true });
    const before = await snapshot(root);
    // EISDIR on POSIX and on current Windows node; EPERM/EACCES also acceptable on other platforms.
    await expect(planAgents(root, policy())).rejects.toThrow(new RegExp(`${rel(t).replace(/\./g, '\\.')} cannot be read: (EISDIR|EPERM|EACCES); remove or rename`));
    expect(await snapshot(root)).toEqual(before);
  });

  it('the error is thrown even when earlier tiers were already planned (no partial plan is returned)', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, rel('standard')), { recursive: true }); // last in render order
    await expect(planAgents(root, policy())).rejects.toThrow(/specsquad-standard\.md cannot be read/);
  });

  it('errors are reported in render order: an earlier hand-written file wins over a later directory', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, '.claude/agents'), { recursive: true });
    await writeFile(path.join(root, rel('light')), 'mine');
    await mkdir(path.join(root, rel('critical')));
    await expect(planAgents(root, policy())).rejects.toThrow(/specsquad-light\.md exists and was not generated/);
  });
});

describe('generateAgents with a directory at an agent path', () => {
  it('propagates the error and writes/removes nothing, even with outdated and stale generated files present', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    const dir = path.join(root, '.claude/agents');
    // outdated generated file (would be rewritten) + stale generated file (would be removed)
    await writeFile(path.join(dir, 'specsquad-light.md'), (await readFile(path.join(dir, 'specsquad-light.md'), 'utf8')).replace('model: haiku', 'model: sonnet'));
    await writeFile(path.join(dir, 'specsquad-old.md'), `${GENERATED_MARKER}\n`);
    // replace the reviewer file with a directory (last-but-one in order, after light)
    await rm(path.join(dir, 'specsquad-reviewer.md'));
    await mkdir(path.join(dir, 'specsquad-reviewer.md'));
    const before = await snapshot(root);
    await expect(generateAgents(root, policy())).rejects.toThrow(/specsquad-reviewer\.md cannot be read/);
    expect(await snapshot(root)).toEqual(before);
  });

  it('dry run also throws (it must not report a plan that cannot be carried out)', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, rel('light')), { recursive: true });
    await expect(generateAgents(root, policy(), { dryRun: true })).rejects.toThrow(/cannot be read/);
  });

  it('fresh repo + directory at one path: none of the other four agent files are created', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, rel('standard')), { recursive: true });
    await expect(generateAgents(root, policy())).rejects.toThrow(/cannot be read/);
    expect(await readdir(path.join(root, '.claude/agents'))).toEqual(['specsquad-standard.md']);
  });

  it('after the user removes the directory, generate succeeds', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, rel('light')), { recursive: true });
    await expect(generateAgents(root, policy())).rejects.toThrow();
    await rm(path.join(root, rel('light')), { recursive: true });
    const res = await generateAgents(root, policy());
    expect(res.written.sort()).toEqual(TIERS.map(rel));
  });
});

describe('planAgents: genuinely missing file must still plan a create (regression guard)', () => {
  it('no .claude at all', async () => {
    const root = await copyFixture();
    const plan = await planAgents(root, policy());
    expect(plan.changed.map((f) => [f.relPath, f.exists]).sort()).toEqual(TIERS.map((t) => [rel(t), false]).sort());
  });
  it('.claude exists, agents/ does not', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, '.claude'));
    const plan = await planAgents(root, policy());
    expect(plan.changed).toHaveLength(5);
  });
  it('agents/ exists but is empty', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, '.claude/agents'), { recursive: true });
    const plan = await planAgents(root, policy());
    expect(plan.changed.every((f) => !f.exists)).toBe(true);
    expect(plan.changed).toHaveLength(5);
  });
  it('one file missing among present, up-to-date ones is planned as a create', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    await rm(path.join(root, rel('heavy')));
    const plan = await planAgents(root, policy());
    expect(plan.changed.map((f) => [f.relPath, f.exists])).toEqual([[rel('heavy'), false]]);
    expect(plan.unchanged).toHaveLength(4);
  });
});

describe('planAgents: error-code classification (mocked readFile)', () => {
  it('ENOENT is "missing" -> planned as create', async () => {
    const root = await copyFixture();
    failReadOf('specsquad-light.md', 'ENOENT');
    const plan = await planAgents(root, policy());
    expect(plan.changed.find((f) => f.relPath === rel('light'))).toMatchObject({ exists: false });
  });
  it.each(['EISDIR', 'EPERM', 'EACCES', 'EBUSY', 'EIO', 'EMFILE'])('%s is surfaced with the code in the message', async (code) => {
    const root = await copyFixture();
    failReadOf('specsquad-light.md', code);
    await expect(planAgents(root, policy())).rejects.toThrow(`${rel('light')} cannot be read: ${code}; remove or rename what is at that path`);
  });
  it('ENOTDIR is surfaced by planAgents itself (documented behaviour of the new code)', async () => {
    const root = await copyFixture();
    failReadOf('specsquad-light.md', 'ENOTDIR');
    await expect(planAgents(root, policy())).rejects.toThrow(/cannot be read: ENOTDIR/);
  });
  it('an error without a code still throws a readable message instead of planning a create', async () => {
    const root = await copyFixture();
    failReadOf('specsquad-light.md', undefined);
    await expect(planAgents(root, policy())).rejects.toThrow(/specsquad-light\.md cannot be read: Error: mock undefined/);
  });
});

describe('planAgents: a regular file where a parent directory belongs', () => {
  // POSIX: lstat/readFile through a file gives ENOTDIR. Windows: ENOENT. Either way the write
  // cannot succeed (mkdir fails), so planAgents should not offer a create.
  it('.claude is a regular file: plan must not offer to create files under it', async () => {
    const root = await copyFixture();
    await writeFile(path.join(root, '.claude'), 'not a dir');
    const r = await planAgents(root, policy()).catch((e: Error) => e);
    expect(r, 'planned creates under a regular file').toBeInstanceOf(Error);
  });
  it('.claude/agents is a regular file: plan must not offer to create files under it', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, '.claude'));
    await writeFile(path.join(root, '.claude/agents'), 'not a dir');
    const r = await planAgents(root, policy()).catch((e: Error) => e);
    expect(r, 'planned creates under a regular file').toBeInstanceOf(Error);
  });
  it('.claude is a regular file: generateAgents fails and leaves it untouched', async () => {
    const root = await copyFixture();
    await writeFile(path.join(root, '.claude'), 'not a dir');
    await expect(generateAgents(root, policy())).rejects.toThrow();
    expect(await readFile(path.join(root, '.claude'), 'utf8')).toBe('not a dir');
  });
});

describe('stale scan: unreadable entry fails closed', () => {
  it('a directory named specsquad-old.md is not queued for removal and does not throw', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    await mkdir(path.join(root, '.claude/agents/specsquad-old.md'));
    const plan = await planAgents(root, policy());
    expect(plan.stale).toEqual([]);
    expect(plan.changed).toEqual([]);
    const res = await generateAgents(root, policy());
    expect(res.removed).toEqual([]);
  });
  it.each(['EACCES', 'EPERM', 'EIO'])('an entry whose read fails with %s is never listed as stale (even if it holds the marker)', async (code) => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    await writeFile(path.join(root, '.claude/agents/specsquad-old.md'), `${GENERATED_MARKER}\n`);
    failReadOf('specsquad-old.md', code);
    const plan = await planAgents(root, policy());
    expect(plan.stale).toEqual([]);
    const res = await generateAgents(root, policy());
    expect(res.removed).toEqual([]);
    vi.restoreAllMocks();
    expect(await readFile(path.join(root, '.claude/agents/specsquad-old.md'), 'utf8')).toContain(GENERATED_MARKER);
  });
  it('control: the same file when readable IS stale', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    await writeFile(path.join(root, '.claude/agents/specsquad-old.md'), `${GENERATED_MARKER}\n`);
    expect((await planAgents(root, policy())).stale).toEqual(['.claude/agents/specsquad-old.md']);
  });
  it('a hand-written (marker-less) specsquad-old.md is never stale', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    await writeFile(path.join(root, '.claude/agents/specsquad-old.md'), 'mine');
    expect((await planAgents(root, policy())).stale).toEqual([]);
  });
});

describe('POSIX parent-is-a-file simulation (ENOTDIR from lstat, as Linux/macOS report it)', () => {
  it('planAgents rejects with ENOTDIR before readFile is ever consulted: no create is planned, same as before the fix', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, '.claude/agents'), { recursive: true }); // so lstat walks down to .claude/agents
    const real = nodeFs.lstat.bind(nodeFs);
    vi.spyOn(nodeFs, 'lstat').mockImplementation((async (p: any, ...rest: any[]) => {
      if (String(p).replace(/\\/g, '/').endsWith('.claude/agents')) throw Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' });
      return (real as any)(p, ...rest);
    }) as any);
    const readSpy = vi.spyOn(nodeFs, 'readFile');
    await expect(planAgents(root, policy())).rejects.toMatchObject({ code: 'ENOTDIR' });
    expect(readSpy.mock.calls.filter(([p]) => String(p).includes('specsquad-'))).toEqual([]);
  });
});
