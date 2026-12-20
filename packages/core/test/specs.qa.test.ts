/**
 * QA for merged specs: the incremental store, parser edge cases, name checks,
 * and the read-only guarantee through the CLI. Rule numbers refer to
 * `openspec/changes/finished-work/design.md`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProjectStore, WATCH_DIRS, classifyPath, isCapabilityName, loadProject, parseRequirements, type Project } from '@specsquad/core';
import { mkdtempReal } from '@test/tmp';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function repo(): Promise<string> {
  const d = await mkdtempReal('specsquad-specsqa-');
  dirs.push(d);
  await mkdir(path.join(d, 'openspec/changes'), { recursive: true });
  return d;
}
const put = async (root: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};
const names = (p: Project | undefined) => p!.capabilities.map((c) => c.name);
const view = (p: Project) => {
  const { recent: _r, ...rest } = p;
  return rest;
};

describe('classifyPath for merged specs', () => {
  it('sends every path under openspec/specs to a full reload, in either slash style', () => {
    for (const p of ['openspec/specs', 'openspec/specs/', 'openspec/specs/auth', 'openspec/specs/auth/spec.md', 'openspec\\specs\\auth\\spec.md', './openspec/specs/auth/spec.md', 'openspec//specs//auth/spec.md', 'openspec/specs/.hidden/spec.md']) {
      expect(classifyPath(p), p).toEqual({ kind: 'all' });
    }
  });
  it('does not treat a sibling that merely starts with "specs" as specs', () => {
    for (const p of ['openspec/specs-old/x/spec.md', 'openspec/specsX', 'openspec/other/specs/a']) {
      expect(classifyPath(p), p).toEqual({ kind: 'none' });
    }
  });
});

describe('ProjectStore keeps capabilities fresh', () => {
  const A = '### Requirement: One\n';
  it('shows an edit to an existing spec.md on the next applyChanges (and equals a fresh load)', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', A);
    const s = new ProjectStore(d);
    await s.load();
    expect(s.project!.capabilities[0]!.requirements.map((r) => r.text)).toEqual(['One']);
    await put(d, 'openspec/specs/auth/spec.md', `# t\n${A}### Requirement: Two\n`);
    await s.applyChanges(['openspec/specs/auth/spec.md']);
    expect(s.project!.capabilities[0]!.requirements.map((r) => [r.text, r.line])).toEqual([['One', 2], ['Two', 3]]);
    expect(view(s.project!)).toEqual(view(await loadProject(d)));
  });
  it('shows an added capability folder, via the folder path or the file path', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', A);
    const s = new ProjectStore(d);
    await s.load();
    await put(d, 'openspec/specs/billing/spec.md', A);
    await s.applyChanges(['openspec/specs/billing']);
    expect(names(s.project)).toEqual(['auth', 'billing']);
    await put(d, 'openspec/specs/zeta/spec.md', A);
    await s.applyChanges(['openspec\\specs\\zeta\\spec.md']);
    expect(names(s.project)).toEqual(['auth', 'billing', 'zeta']);
  });
  it('drops a removed capability folder, and a capability whose spec.md alone is removed', async () => {
    const d = await repo();
    for (const n of ['a', 'b', 'c']) await put(d, `openspec/specs/${n}/spec.md`, A);
    const s = new ProjectStore(d);
    await s.load();
    await rm(path.join(d, 'openspec/specs/a'), { recursive: true });
    await s.applyChanges(['openspec/specs/a']);
    expect(names(s.project)).toEqual(['b', 'c']);
    await rm(path.join(d, 'openspec/specs/b/spec.md'));
    await s.applyChanges(['openspec/specs/b/spec.md']);
    expect(names(s.project)).toEqual(['c']);
    await rm(path.join(d, 'openspec/specs'), { recursive: true });
    await s.applyChanges(['openspec/specs']);
    expect(s.project!.capabilities).toEqual([]);
    expect(view(s.project!)).toEqual(view(await loadProject(d)));
  });
  it('a change-only update after a specs edit does not lose or resurrect capabilities', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', A);
    await put(d, 'openspec/changes/add-x/proposal.md', '# x\n');
    const s = new ProjectStore(d);
    await s.load();
    await rm(path.join(d, 'openspec/specs/auth'), { recursive: true });
    await s.applyChanges(['openspec/specs/auth/spec.md']);
    await put(d, 'openspec/changes/add-x/tasks.md', '## 1. A\n- [ ] 1.1 Do it\n');
    await s.applyChanges(['openspec/changes/add-x/tasks.md']);
    expect(s.project!.capabilities).toEqual([]);
    expect(s.project!.changes[0]!.tasks.length).toBe(1);
    expect(view(s.project!)).toEqual(view(await loadProject(d)));
  });
  it('spec warnings (oversize spec) keep the store reloading fully, never stale', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', A.repeat(600)); // 500 cap => warning
    const s = new ProjectStore(d);
    await s.load();
    expect(s.project!.warnings.some((w) => w.file.startsWith('openspec/specs'))).toBe(true);
    await put(d, 'openspec/specs/auth/spec.md', A);
    await s.applyChanges(['openspec/specs/auth/spec.md']);
    expect(s.project!.capabilities[0]!.requirements).toHaveLength(1);
    expect(s.project!.warnings.some((w) => w.file.startsWith('openspec/specs'))).toBe(false);
  });
});

describe('hosts watch openspec/specs, or the store never hears of an edit', () => {
  it('WATCH_DIRS (the CLI watcher) covers openspec/specs', () => {
    const covers = [...WATCH_DIRS].some((w) => w === 'openspec' || w === 'openspec/specs');
    expect(covers, `WATCH_DIRS = ${JSON.stringify([...WATCH_DIRS])}`).toBe(true);
  });
  it('the VS Code extension creates a watcher that covers openspec/specs', async () => {
    const src = await readFile(fileURLToPath(new URL('../../vscode/src/extension.ts', import.meta.url)), 'utf8');
    const m = /for \(const glob of \[([^\]]*)\]/.exec(src);
    expect(m, 'watcher glob list not found').not.toBeNull();
    expect(m![1], `watcher globs: ${m![1]}`).toMatch(/openspec\/specs|openspec\/\*\*|openspec\{/);
  });
});

describe('parseRequirements on real-world markdown', () => {
  it('numbers lines correctly in a CRLF file, last requirement with no trailing newline', () => {
    const src = '# t\r\n\r\n### Requirement: A\r\nbody\r\n### Requirement: B';
    expect(parseRequirements(src).requirements).toEqual([{ text: 'A', line: 3 }, { text: 'B', line: 5 }]);
  });
  it('numbers lines correctly with a lone CR and a mix of endings', () => {
    const src = '# t\r### Requirement: A\n\r\n### Requirement: B\r\n### Requirement: C';
    expect(parseRequirements(src).requirements.map((r) => [r.text, r.line])).toEqual([['A', 2], ['B', 4], ['C', 5]]);
  });
  it('a requirement as the only content, and as the final line with a trailing newline', () => {
    expect(parseRequirements('### Requirement: Only')).toEqual({ requirements: [{ text: 'Only', line: 1 }], truncated: 0 });
    expect(parseRequirements('### Requirement: Only\n').requirements).toEqual([{ text: 'Only', line: 1 }]);
    expect(parseRequirements('')).toEqual({ requirements: [], truncated: 0 });
  });
  it('does not match deeper headings, or a heading missing its colon', () => {
    const src = '#### Requirement: no\n### Requirement no\n## Requirement: no\n### Requirements: no\n';
    expect(parseRequirements(src).requirements).toEqual([]);
  });
  it('trims tabs and trailing spaces from the text', () => {
    expect(parseRequirements('###\t Requirement:\t Name with  gap \t\n').requirements[0]!.text).toBe('Name with  gap');
  });
  it('the per-capability cap is exact: 500 kept, the rest counted, line numbers intact', () => {
    const src = Array.from({ length: 503 }, (_, i) => `### Requirement: R${i}`).join('\n');
    const r = parseRequirements(src);
    expect(r.requirements).toHaveLength(500);
    expect(r.requirements[499]).toEqual({ text: 'R499', line: 500 });
    expect(r.truncated).toBe(3);
  });
  // The task parser (tasks.ts:39) skips fenced code; a spec that documents its
  // own format inside a fence would otherwise list example requirements as real.
  it('ignores a requirement heading that sits inside a code fence', () => {
    const src = ['# t', '```markdown', '### Requirement: Example only', '```', '### Requirement: Real', '~~~', '### Requirement: Tilde example', '~~~'].join('\n');
    expect(parseRequirements(src).requirements).toEqual([{ text: 'Real', line: 5 }]);
  });
});

describe('isCapabilityName: one path segment, Windows included', () => {
  it('refuses every separator and drive form, however spelt', () => {
    for (const n of ['a/b', 'a\\b', '/abs', '\\abs', 'C:', 'C:foo', 'c:\\x', '\\\\server\\share', '\\\\?\\C:\\x', 'a\0', '..\\x', 'a/..', 'x:y']) {
      expect(isCapabilityName(n), JSON.stringify(n)).toBe(false);
    }
  });
  it('accepts lookalikes that are single segments', () => {
    for (const n of ['..a', 'a..', '...', 'a.b', 'con-1', 'nul_x', 'aux1', 'com10', 'My Spec', 'ünï', '日本']) {
      expect(isCapabilityName(n), n).toBe(true);
    }
  });
  // Win32 strips trailing dots and spaces, so `con ` is the device CON and
  // `foo.` is the folder `foo`. Listing returns what is on disk, so these are
  // rare, but a repo checked out on Windows can still carry them.
  it('refuses trailing-space/dot device names and the extra Win32 device names', () => {
    for (const n of ['con ', 'nul .md', 'CONIN$', 'CONOUT$', 'COM\u00B9', 'LPT\u00B2']) {
      expect(isCapabilityName(n), JSON.stringify(n)).toBe(false);
    }
  });
});

describe('read-only guarantee through the CLI (R10, 4.5)', () => {
  const CLI = fileURLToPath(new URL('../../cli/dist/index.js', import.meta.url));
  async function snapshot(root: string, rel = ''): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const e of await readdir(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r === '.specsquad' || /^\.claude\/agents\/specsquad-[^/]*\.md$/.test(r)) continue;
      if (e.isDirectory()) Object.assign(out, await snapshot(root, r));
      else out[r] = createHash('sha1').update(await readFile(path.join(root, r))).digest('hex');
    }
    return out;
  }
  it('no command changes anything outside .specsquad/ and .claude/agents/specsquad-*.md', async () => {
    const d = await repo();
    await put(d, 'openspec/specs/auth/spec.md', '# a\r\n### Requirement: One\r\n');
    await put(d, 'openspec/specs/__proto__/spec.md', '### Requirement: P\n');
    await put(d, 'openspec/changes/add-x/proposal.md', '# x\n');
    await put(d, 'openspec/changes/add-x/tasks.md', '## 1. A\n- [ ] 1.1 Do it\n');
    await put(d, 'openspec/changes/add-x/specs/auth/spec.md', '## ADDED Requirements\n### Requirement: New\n');
    const before = await snapshot(d);
    expect(Object.keys(before).length).toBeGreaterThan(3);
    for (const args of [['init'], ['validate'], ['list'], ['next'], ['report'], ['gen-agents'], ['dry-run']]) {
      try {
        execFileSync(process.execPath, [CLI, ...args, '--cwd', d], { stdio: 'pipe', timeout: 60_000 });
      } catch {
        /* a non-zero exit is fine here; only writes matter */
      }
    }
    expect(await snapshot(d)).toEqual(before);
  });
});

