/**
 * QA for planAgents / checkWritable (extension "Set Up Agents" no longer writes; core only plans).
 * Every test works on a temp copy of the basic fixture.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkWritable,
  generateAgents,
  parsePolicy,
  planAgents,
  renderAgents,
  safeWriteFile,
  DEFAULT_POLICY_YAML,
  GENERATED_MARKER,
  UnsafePathError,
} from '@specsquad/core';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic', import.meta.url));
const policy = () => parsePolicy(DEFAULT_POLICY_YAML).policy!;
const ALL = ['critical', 'heavy', 'light', 'reviewer', 'standard'].map((t) => `.claude/agents/specsquad-${t}.md`);

const cleanup: string[] = [];
afterEach(async () => {
  while (cleanup.length) await rm(cleanup.pop()!, { recursive: true, force: true });
});
async function tmp(prefix = 'specsquad-plan-'): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), prefix));
  cleanup.push(d);
  return d;
}
async function copyFixture(): Promise<string> {
  const d = await tmp();
  await cp(FIXTURE, d, { recursive: true });
  return d;
}
/** path -> sha1 of every file (and "<dir>" for empty dirs) under root */
async function snapshot(root: string): Promise<Record<string, string>> {
  const m: Record<string, string> = {};
  async function walk(dir: string) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (e.isDirectory()) {
        m[rel + '/'] = '<dir>';
        await walk(p);
      } else m[rel] = createHash('sha1').update(await readFile(p)).digest('hex');
    }
  }
  await walk(root);
  return m;
}
const exists = (p: string) => stat(p).then(() => true, () => false);
/** Returns false when this machine does not allow creating the link. */
async function tryLink(target: string, link: string, type: 'junction' | 'file' | 'dir'): Promise<boolean> {
  try {
    await symlink(target, link, type);
    return true;
  } catch {
    return false;
  }
}

describe('checkWritable', () => {
  it('returns the absolute target for allowed paths, even when nothing exists yet', async () => {
    const root = await tmp();
    expect(await checkWritable(root, '.claude/agents/specsquad-light.md')).toBe(path.resolve(root, '.claude', 'agents', 'specsquad-light.md'));
    expect(await checkWritable(root, '.specsquad/routing.yaml')).toBe(path.resolve(root, '.specsquad', 'routing.yaml'));
    expect(await exists(path.join(root, '.claude'))).toBe(false);
    expect(await exists(path.join(root, '.specsquad'))).toBe(false);
  });

  it.each([
    'openspec/changes/x/tasks.md',
    '../outside.md',
    '.claude/agents/other.md',
    '.claude/agents/specsquad-light.txt',
    '.claude/agents/sub/specsquad-light.md',
    '.claude/settings.json',
    '.claude/agents/specsquad-LIGHT.md',
    '.claude/agents/specsquad-light.md:stream',
    '.specsquad',
    'C:/Windows/x.md',
    '/etc/passwd',
  ])('rejects %s', async (rel) => {
    const root = await tmp();
    await expect(checkWritable(root, rel)).rejects.toBeInstanceOf(UnsafePathError);
  });

  it('rejects a symlinked .claude folder and a symlinked .claude/agents folder', async () => {
    const root = await tmp();
    const outside = await tmp('specsquad-out-');
    if (!(await tryLink(outside, path.join(root, '.claude'), 'junction'))) return;
    await expect(checkWritable(root, '.claude/agents/specsquad-light.md')).rejects.toBeInstanceOf(UnsafePathError);

    const root2 = await tmp();
    await mkdir(path.join(root2, '.claude'));
    if (!(await tryLink(outside, path.join(root2, '.claude', 'agents'), 'junction'))) return;
    await expect(checkWritable(root2, '.claude/agents/specsquad-light.md')).rejects.toBeInstanceOf(UnsafePathError);
  });

  it('rejects when the file itself is a symlink', async () => {
    const root = await tmp();
    const outside = await tmp('specsquad-out-');
    await writeFile(path.join(outside, 'victim.md'), 'victim');
    await mkdir(path.join(root, '.claude', 'agents'), { recursive: true });
    if (!(await tryLink(path.join(outside, 'victim.md'), path.join(root, '.claude', 'agents', 'specsquad-light.md'), 'file'))) return;
    await expect(checkWritable(root, '.claude/agents/specsquad-light.md')).rejects.toBeInstanceOf(UnsafePathError);
    expect(await readFile(path.join(outside, 'victim.md'), 'utf8')).toBe('victim');
  });
});

describe('planAgents', () => {
  it('new repo: every file is a new change with the rendered content, and nothing is written', async () => {
    const root = await copyFixture();
    const before = await snapshot(root);
    const plan = await planAgents(root, policy());
    expect(plan.changed.map((f) => f.relPath).sort()).toEqual(ALL);
    expect(plan.changed.every((f) => f.exists === false)).toBe(true);
    expect(plan.unchanged).toEqual([]);
    expect(plan.stale).toEqual([]);
    const rendered = new Map(renderAgents(policy()).map((f) => [f.relPath, f.content]));
    for (const f of plan.changed) {
      expect(f.content).toBe(rendered.get(f.relPath));
      expect(f.content).toContain(GENERATED_MARKER);
    }
    expect(await snapshot(root)).toEqual(before);
    expect(await exists(path.join(root, '.claude'))).toBe(false);
  });

  it('empty repo with no openspec/ at all still plans (it only needs a policy)', async () => {
    const root = await tmp();
    const plan = await planAgents(root, policy());
    expect(plan.changed).toHaveLength(5);
    expect(await readdir(root)).toEqual([]);
  });

  it('after generateAgents: everything unchanged, nothing to do', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    const plan = await planAgents(root, policy());
    expect(plan.changed).toEqual([]);
    expect(plan.stale).toEqual([]);
    expect(plan.unchanged.sort()).toEqual(ALL);
  });

  it('outdated generated file is "changed" with exists=true; others stay unchanged', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    const p = path.join(root, '.claude/agents/specsquad-light.md');
    const old = (await readFile(p, 'utf8')).replace('model: haiku', 'model: sonnet');
    await writeFile(p, old);
    const before = await snapshot(root);
    const plan = await planAgents(root, policy());
    expect(plan.changed.map((f) => [f.relPath, f.exists])).toEqual([['.claude/agents/specsquad-light.md', true]]);
    expect(plan.changed[0]!.content).toContain('model: haiku');
    expect(plan.unchanged).toHaveLength(4);
    expect(await snapshot(root)).toEqual(before); // file on disk still the old content
    expect(await readFile(p, 'utf8')).toBe(old);
  });

  it('generated file with CRLF line endings (git autocrlf) is treated as changed, not as hand-written', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    const p = path.join(root, '.claude/agents/specsquad-light.md');
    await writeFile(p, (await readFile(p, 'utf8')).replace(/\n/g, '\r\n'));
    const plan = await planAgents(root, policy());
    expect(plan.changed.map((f) => [f.relPath, f.exists])).toEqual([['.claude/agents/specsquad-light.md', true]]);
  });

  it('refuses a hand-written file with an agent name, throws before reporting anything, writes nothing', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, '.claude/agents'), { recursive: true });
    await writeFile(path.join(root, '.claude/agents/specsquad-heavy.md'), 'mine');
    const before = await snapshot(root);
    await expect(planAgents(root, policy())).rejects.toThrow(/specsquad-heavy\.md exists and was not generated/);
    expect(await snapshot(root)).toEqual(before);
  });

  it('a hand-written file that merely mentions nothing of the marker is refused even when empty', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, '.claude/agents'), { recursive: true });
    await writeFile(path.join(root, '.claude/agents/specsquad-light.md'), '');
    await expect(planAgents(root, policy())).rejects.toThrow(/not generated/);
  });

  it('a directory sitting where an agent file belongs is reported, not silently planned', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, '.claude/agents/specsquad-light.md'), { recursive: true });
    // readFile on a directory fails; the plan must not treat that as "missing" and offer to create it.
    const plan = await planAgents(root, policy()).catch((e: Error) => e);
    if (!(plan instanceof Error)) {
      const light = plan.changed.find((f) => f.relPath.endsWith('specsquad-light.md'));
      expect(light, 'directory at the agent path was planned as a new file').toBeUndefined();
    }
  });

  it('stale: generated specsquad-* files no tier uses are listed; hand-written and foreign files are not', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    const dir = path.join(root, '.claude/agents');
    await writeFile(path.join(dir, 'specsquad-old.md'), `---\nname: specsquad-old\n---\n${GENERATED_MARKER}\n`);
    await writeFile(path.join(dir, 'specsquad-mine.md'), 'hand written');
    await writeFile(path.join(dir, 'other.md'), `${GENERATED_MARKER}`);
    await writeFile(path.join(dir, 'specsquad-notes.txt'), `${GENERATED_MARKER}`);
    const plan = await planAgents(root, policy());
    expect(plan.stale).toEqual(['.claude/agents/specsquad-old.md']);
    expect(plan.changed).toEqual([]);
  });

  it('stale: dropping the review block and a tier makes those files stale', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    const small = parsePolicy('version: 1\ndefault: standard\ntiers:\n  standard: { model: sonnet, effort: medium }\n').policy!;
    const plan = await planAgents(root, small);
    expect([...plan.stale].sort()).toEqual(ALL.filter((f) => !f.endsWith('-standard.md')));
    expect(plan.unchanged).toEqual(['.claude/agents/specsquad-standard.md']);
    // planning removes nothing
    for (const f of ALL) expect(await exists(path.join(root, f))).toBe(true);
  });

  it('symlinked .claude is refused with UnsafePathError and nothing lands outside', async () => {
    const root = await copyFixture();
    const outside = await tmp('specsquad-out-');
    if (!(await tryLink(outside, path.join(root, '.claude'), 'junction'))) return;
    await expect(planAgents(root, policy())).rejects.toBeInstanceOf(UnsafePathError);
    expect(await readdir(outside)).toEqual([]);
  });

  it('symlinked .claude/agents is refused', async () => {
    const root = await copyFixture();
    const outside = await tmp('specsquad-out-');
    await mkdir(path.join(root, '.claude'));
    if (!(await tryLink(outside, path.join(root, '.claude', 'agents'), 'junction'))) return;
    await expect(planAgents(root, policy())).rejects.toBeInstanceOf(UnsafePathError);
    await expect(generateAgents(root, policy())).rejects.toBeInstanceOf(UnsafePathError);
    expect(await readdir(outside)).toEqual([]);
  });

  it('a symlink where one agent file belongs is refused, target untouched', async () => {
    const root = await copyFixture();
    const outside = await tmp('specsquad-out-');
    await writeFile(path.join(outside, 'victim.md'), `${GENERATED_MARKER}\nvictim`);
    await mkdir(path.join(root, '.claude/agents'), { recursive: true });
    if (!(await tryLink(path.join(outside, 'victim.md'), path.join(root, '.claude/agents/specsquad-light.md'), 'file'))) return;
    await expect(planAgents(root, policy())).rejects.toBeInstanceOf(UnsafePathError);
    await expect(generateAgents(root, policy())).rejects.toBeInstanceOf(UnsafePathError);
    expect(await readFile(path.join(outside, 'victim.md'), 'utf8')).toBe(`${GENERATED_MARKER}\nvictim`);
  });
});

describe('generateAgents (built on planAgents)', () => {
  it('writes new files, rewrites outdated ones, removes stale ones, and reports them', async () => {
    const root = await copyFixture();
    const first = await generateAgents(root, policy());
    expect(first.written.sort()).toEqual(ALL);
    expect(first.removed).toEqual([]);
    expect(first.unchanged).toEqual([]);

    const dir = path.join(root, '.claude/agents');
    await writeFile(path.join(dir, 'specsquad-light.md'), (await readFile(path.join(dir, 'specsquad-light.md'), 'utf8')).replace('effort: low', 'effort: max'));
    await writeFile(path.join(dir, 'specsquad-old.md'), `${GENERATED_MARKER}\n`);
    await writeFile(path.join(dir, 'specsquad-mine.md'), 'hand');
    const second = await generateAgents(root, policy());
    expect(second.written).toEqual(['.claude/agents/specsquad-light.md']);
    expect(second.removed).toEqual(['.claude/agents/specsquad-old.md']);
    expect(second.unchanged).toHaveLength(4);
    expect(await exists(path.join(dir, 'specsquad-old.md'))).toBe(false);
    expect(await readFile(path.join(dir, 'specsquad-mine.md'), 'utf8')).toBe('hand');
    expect(await readFile(path.join(dir, 'specsquad-light.md'), 'utf8')).toContain('effort: low');
    // no temp files left behind
    expect((await readdir(dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('dryRun reports exactly what the plan says and changes nothing', async () => {
    const root = await copyFixture();
    await generateAgents(root, policy());
    const dir = path.join(root, '.claude/agents');
    await writeFile(path.join(dir, 'specsquad-old.md'), `${GENERATED_MARKER}\n`);
    await rm(path.join(dir, 'specsquad-heavy.md'));
    const before = await snapshot(root);
    const plan = await planAgents(root, policy());
    const dry = await generateAgents(root, policy(), { dryRun: true });
    expect(dry.written).toEqual(plan.changed.map((f) => f.relPath));
    expect(dry.removed).toEqual(plan.stale);
    expect(dry.unchanged).toEqual(plan.unchanged);
    expect(dry.written).toEqual(['.claude/agents/specsquad-heavy.md']);
    expect(await snapshot(root)).toEqual(before);
  });

  it('one hand-written file blocks the whole run: no other agent is written or removed', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, '.claude/agents'), { recursive: true });
    await writeFile(path.join(root, '.claude/agents/specsquad-standard.md'), 'mine');
    await writeFile(path.join(root, '.claude/agents/specsquad-old.md'), `${GENERATED_MARKER}\n`);
    const before = await snapshot(root);
    await expect(generateAgents(root, policy())).rejects.toThrow(/not generated/);
    expect(await snapshot(root)).toEqual(before);
  });

  it('only touches .claude/agents/specsquad-*.md', async () => {
    const root = await copyFixture();
    await mkdir(path.join(root, '.claude'), { recursive: true });
    await writeFile(path.join(root, '.claude/settings.json'), '{}');
    await writeFile(path.join(root, 'CLAUDE.md'), 'x');
    const before = await snapshot(root);
    await generateAgents(root, policy());
    const after = await snapshot(root);
    for (const k of Object.keys(before)) expect(after[k], k).toBe(before[k]);
    const added = Object.keys(after).filter((k) => !(k in before) && !k.endsWith('/'));
    expect(added.sort()).toEqual(ALL);
  });

  it('a stale file reached through a symlink is not deleted through the link (observation: run fails after writing)', async () => {
    const root = await copyFixture();
    const outside = await tmp('specsquad-out-');
    await writeFile(path.join(outside, 'victim.md'), `${GENERATED_MARKER}\nvictim`);
    await mkdir(path.join(root, '.claude/agents'), { recursive: true });
    if (!(await tryLink(path.join(outside, 'victim.md'), path.join(root, '.claude/agents/specsquad-gone.md'), 'file'))) return;
    await generateAgents(root, policy()).catch(() => undefined);
    expect(await readFile(path.join(outside, 'victim.md'), 'utf8')).toBe(`${GENERATED_MARKER}\nvictim`);
  });

  it('safeWriteFile still refuses non-agent paths after the safeWrite refactor', async () => {
    const root = await tmp();
    await expect(safeWriteFile(root, '.claude/agents/other.md', 'x')).rejects.toBeInstanceOf(UnsafePathError);
    await expect(safeWriteFile(root, 'CLAUDE.md', 'x')).rejects.toBeInstanceOf(UnsafePathError);
    expect(await readdir(root)).toEqual([]);
  });
});
