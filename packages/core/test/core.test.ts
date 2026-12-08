import { describe, expect, it } from 'vitest';
import { cp, mkdtemp, readFile, rm, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkTarget,
  findTask,
  generateAgents,
  renderAgents,
  loadProject,
  parsePolicy,
  parseTasks,
  appendDecision,
  DEFAULT_POLICY_YAML,
  UnsafePathError,
} from '@specsquad/core';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic', import.meta.url));

async function copyFixture(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'specsquad-'));
  await cp(FIXTURE, dir, { recursive: true });
  return dir;
}

describe('parseTasks', () => {
  it('reads sections, numbers, done state and tier hints, with CRLF', () => {
    const tasks = parseTasks('c', '## 1. A\r\n- [x] 1.1 One\r\n- [ ] 1.2 Two [tier:heavy]\r\n');
    expect(tasks.map((t) => [t.number, t.section, t.text, t.done, t.tierHint])).toEqual([
      ['1.1', '1. A', 'One', true, undefined],
      ['1.2', '1. A', 'Two', false, 'heavy'],
    ]);
  });

  it('keeps task keys stable when numbering changes', () => {
    const a = parseTasks('c', '- [ ] 1.1 Do the thing\n');
    const b = parseTasks('c', '- [ ] 1.1 New first task\n- [ ] 1.2 Do the thing\n');
    expect(b[1]!.key).toBe(a[0]!.key);
  });

  it('ignores checkboxes in code fences', () => {
    expect(parseTasks('c', '```\n- [ ] not a task\n```\n- [ ] real\n')).toHaveLength(1);
  });
});

describe('policy', () => {
  it('accepts the default policy', () => {
    const r = parsePolicy(DEFAULT_POLICY_YAML);
    expect(r.policy).toBeDefined();
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('reports unknown tiers with a line number', () => {
    const r = parsePolicy('version: 1\ndefault: standard\ntiers:\n  light: { model: haiku, effort: low }\n');
    expect(r.policy).toBeUndefined();
    expect(r.issues[0]).toMatchObject({ path: 'default', line: 2 });
  });

  it('rejects tier names and models that could inject into agent files', () => {
    const r = parsePolicy('version: 1\ndefault: x\ntiers:\n  "x\\ntools: Bash": { model: "opus\\nhooks: x", effort: low }\n');
    expect(r.policy).toBeUndefined();
  });
});

describe('loadProject on the basic fixture', () => {
  it('derives statuses', async () => {
    const p = await loadProject(FIXTURE);
    const status = Object.fromEntries(p.changes.map((c) => [c.id, c.status]));
    expect(status).toEqual({
      'add-auth': 'in_progress',
      'update-docs': 'ready',
      'refactor-core': 'ready',
      'idea-only': 'proposed',
      'initial-setup': 'archived',
    });
  });

  it('routes tasks with override > hint > rule > default and explains why', async () => {
    const p = await loadProject(FIXTURE);
    const tier = (ref: string) => findTask(p, ref)!.routing;
    expect(tier('add-auth#1.3')).toMatchObject({ tier: 'critical', source: 'rule' });
    expect(tier('add-auth#1.3').reason).toContain('"auth"');
    expect(tier('add-auth#1.2')).toMatchObject({ tier: 'heavy', source: 'rule' }); // design names db/migrations/**
    expect(tier('update-docs#1.1')).toMatchObject({ tier: 'light', source: 'rule' });
    expect(tier('update-docs#1.2')).toMatchObject({ tier: 'standard', source: 'hint' });
    expect(tier('refactor-core#1.1')).toMatchObject({ tier: 'heavy', source: 'rule' });
    expect(tier('refactor-core#1.2')).toMatchObject({ tier: 'standard', source: 'default' });
  });

  it('builds the next-up queue: in-progress first, then ready', async () => {
    const p = await loadProject(FIXTURE);
    expect(p.queue.map((q) => `${q.changeId}#${q.task.number}`)).toEqual(['add-auth#1.2', 'refactor-core#1.1', 'update-docs#1.1']);
  });
});

describe('decisions', () => {
  it('applies overrides and clears, and reports orphans', async () => {
    const dir = await copyFixture();
    try {
      const p = await loadProject(dir);
      const t = findTask(p, 'refactor-core#1.2')!;
      await appendDecision(dir, { by: 'test', kind: 'override', taskKey: t.key, tier: 'light' });
      await appendDecision(dir, { by: 'test', kind: 'override', taskKey: 'gone:123', tier: 'light' });
      const p2 = await loadProject(dir);
      expect(findTask(p2, 'refactor-core#1.2')!.routing).toMatchObject({ tier: 'light', source: 'override' });
      expect(p2.orphans).toHaveLength(1);
      await appendDecision(dir, { by: 'test', kind: 'clear', taskKey: t.key });
      expect(findTask(await loadProject(dir), 'refactor-core#1.2')!.routing.source).toBe('default');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('safe writes', () => {
  it('only allows .specsquad/** and .claude/agents/specsquad-*.md', () => {
    const root = path.resolve('/repo');
    expect(() => checkTarget(root, '.specsquad/decisions.jsonl')).not.toThrow();
    expect(() => checkTarget(root, '.claude/agents/specsquad-light.md')).not.toThrow();
    for (const bad of ['openspec/changes/x/tasks.md', '../outside', '.specsquad/../x', '.claude/agents/other.md', '.claude/settings.json']) {
      expect(() => checkTarget(root, bad), bad).toThrow(UnsafePathError);
    }
  });

  it('refuses to write through a symlinked .specsquad folder', async () => {
    const dir = await copyFixture();
    const outside = await mkdtemp(path.join(tmpdir(), 'specsquad-out-'));
    try {
      try {
        await symlink(outside, path.join(dir, '.specsquad'), 'junction');
      } catch {
        return; // symlinks not permitted on this machine
      }
      await expect(appendDecision(dir, { by: 't', kind: 'clear', taskKey: 'x' })).rejects.toThrow(UnsafePathError);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe('generateAgents', () => {
  it('writes one agent per tier plus a reviewer, and is idempotent', async () => {
    const dir = await copyFixture();
    try {
      const policy = parsePolicy(DEFAULT_POLICY_YAML).policy!;
      const first = await generateAgents(dir, policy);
      expect(first.written.sort()).toEqual(
        ['critical', 'heavy', 'light', 'reviewer', 'standard'].map((t) => `.claude/agents/specsquad-${t}.md`),
      );
      const light = await readFile(path.join(dir, '.claude/agents/specsquad-light.md'), 'utf8');
      expect(light).toMatch(/^---\nname: specsquad-light\n[\s\S]*model: haiku\neffort: low\n---/);
      const second = await generateAgents(dir, policy);
      expect(second.written).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('gives the reviewer read-only tools and no Bash', () => {
    const policy = parsePolicy(DEFAULT_POLICY_YAML).policy!;
    const reviewer = renderAgents(policy).find((f) => f.name === 'specsquad-reviewer');
    expect(reviewer?.content).toMatch(/\ntools: "Read, Grep, Glob"\n/);
    expect(reviewer?.content).not.toMatch(/Bash/);
  });

  it('never overwrites a hand-written agent with the same name', async () => {
    const dir = await copyFixture();
    try {
      await mkdir(path.join(dir, '.claude/agents'), { recursive: true });
      const { writeFile } = await import('node:fs/promises');
      await writeFile(path.join(dir, '.claude/agents/specsquad-light.md'), 'mine');
      await expect(generateAgents(dir, parsePolicy(DEFAULT_POLICY_YAML).policy!)).rejects.toThrow(/not generated/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
