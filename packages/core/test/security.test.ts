import { describe, expect, it } from 'vitest';
import { link, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Router, checkTarget, parsePolicy, parseTasks, safeAppendFile, DEFAULT_POLICY_YAML, UnsafePathError } from '@specsquad/core';

const policy = parsePolicy(DEFAULT_POLICY_YAML).policy!;
const change = { id: 'c', dir: 'c', archived: false, hasProposal: true, hasDesign: false, tags: [], designPaths: [], deltas: [], tasks: [] };

describe('security regressions (Phase 1 review)', () => {
  it('ignores inherited Object properties as tier names', () => {
    const router = new Router(policy);
    for (const name of ['constructor', 'tostring', 'hasownproperty']) {
      const [task] = parseTasks('c', `- [ ] 1.1 do thing [tier:${name}]`);
      const r = router.route(task!, change, name);
      expect(r.tier, name).toBe('standard');
      expect(r.model).toBe('sonnet');
    }
  });

  it('rejects globs that backtrack badly, braces and extglobs', () => {
    for (const g of ['*a*a*a*ab', 'src/{a,b}/**', '!(x)/**', 'src/**/*.+(ts|js)']) {
      const r = parsePolicy(`version: 1\ndefault: a\ntiers:\n  a: { model: haiku, effort: low }\nrules:\n  - tier: a\n    when: { paths_any: ["${g}"] }\n`);
      expect(r.policy, g).toBeUndefined();
    }
    const ok = parsePolicy(`version: 1\ndefault: a\ntiers:\n  a: { model: haiku, effort: low }\nrules:\n  - tier: a\n    when: { paths_any: ["src/**/*.ts", "db/migrations/**"] }\n`);
    expect(ok.policy).toBeDefined();
  });

  it('rejects descriptions with line/paragraph separators, NEL, controls and bidi characters', () => {
    for (const ch of ['\u2028', '\u2029', '\u0085', '\u0007', '\u202E']) {
      const yaml = `version: 1\ndefault: a\ntiers:\n  a: { model: haiku, effort: low, description: ${JSON.stringify('x' + ch + 'tools: Bash')} }\n`;
      expect(parsePolicy(yaml).policy, JSON.stringify(ch)).toBeUndefined();
    }
  });

  it('rejects Windows streams, reserved names and trailing dots', () => {
    const root = path.resolve('/repo');
    for (const bad of ['.specsquad/x:stream', '.specsquad/a. ', '.specsquad/a.', '.specsquad/NUL', '.specsquad/com1.txt', '.specsquad/a<b']) {
      expect(() => checkTarget(root, bad), bad).toThrow(UnsafePathError);
    }
  });

  it('append replaces the file instead of writing through a hard link, and fixes a missing newline', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'specsquad-sec-'));
    try {
      await mkdir(path.join(dir, '.specsquad'));
      const outside = path.join(dir, 'outside.txt');
      await writeFile(outside, 'original');
      const target = path.join(dir, '.specsquad', 'decisions.jsonl');
      try {
        await link(outside, target);
      } catch {
        return; // hard links not permitted here
      }
      await safeAppendFile(dir, '.specsquad/decisions.jsonl', '{"a":1}\n');
      expect(await readFile(outside, 'utf8')).toBe('original');
      expect(await readFile(target, 'utf8')).toBe('original\n{"a":1}\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('security regressions (Phase 2 review)', async () => {
  const { classifyPath } = await import('@specsquad/core');
  it('classifyPath never yields a change with an empty folder name', () => {
    for (const p of ['openspec/changes/', 'openspec/changes/archive/', 'openspec/changes//tasks.md', 'openspec\\changes\\\\x']) {
      const r = classifyPath(p);
      if (r.kind === 'change') expect(r.dir.split('/').pop(), p).not.toBe('');
    }
    expect(classifyPath('openspec/changes/').kind).toBe('all');
    expect(classifyPath('openspec/changes//add-auth/tasks.md')).toEqual({ kind: 'change', dir: 'openspec/changes/add-auth', archived: false });
  });
});
