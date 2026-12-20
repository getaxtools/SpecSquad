import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, rm, writeFile, readFile, cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendDecision,
  buildQueue,
  findTask,
  loadPolicy,
  loadProject,
  loadRepo,
  parseDeltas,
  parsePolicy,
  parseTags,
  parseTasks,
  readDecisions,
  type PolicyIssue,
} from '@specsquad/core';
import { mkdtempReal } from '@test/tmp';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic', import.meta.url));
const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function tmp(): Promise<string> {
  const d = await mkdtempReal('specsquad-edge-');
  dirs.push(d);
  return d;
}
async function put(root: string, rel: string, content: string) {
  const f = path.join(root, rel);
  await mkdir(path.dirname(f), { recursive: true });
  await writeFile(f, content);
}
const errors = (issues: PolicyIssue[]) => issues.filter((i) => i.severity === 'error');
const POLICY_HEAD = 'version: 1\ndefault: a\ntiers:\n  a: { model: sonnet, effort: medium }\n  b: { model: opus, effort: high }\n';

describe('repo loading edge cases', () => {
  it('empty dir: no changes, one warning, no throw', async () => {
    const d = await tmp();
    const r = await loadRepo(d);
    expect(r.changes).toEqual([]);
    expect(r.warnings).toEqual([{ file: 'openspec', message: 'no openspec/ folder found' }]);
    const p = await loadProject(d);
    expect(p.changes).toEqual([]);
    expect(p.queue).toEqual([]);
    expect(p.policySource).toBe('builtin');
  });

  it('openspec/ exists but has no changes folder', async () => {
    const d = await tmp();
    await mkdir(path.join(d, 'openspec/specs'), { recursive: true });
    const r = await loadRepo(d);
    expect(r.changes).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('change with no tasks.md is "proposed" with zero tasks', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/c1/proposal.md', '# c1');
    const p = await loadProject(d);
    expect(p.changes[0]).toMatchObject({ id: 'c1', status: 'proposed', total: 0, done: 0 });
    expect(p.queue).toEqual([]);
  });

  it('change with no proposal.md warns', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/c1/tasks.md', '- [ ] a\n');
    const r = await loadRepo(d);
    expect(r.warnings.some((w) => w.message.includes('no proposal.md'))).toBe(true);
    expect(r.changes[0]!.hasProposal).toBe(false);
  });

  it('empty tasks.md and tasks.md with no checkboxes give zero tasks', () => {
    expect(parseTasks('c', '')).toEqual([]);
    expect(parseTasks('c', '# Title\n\nJust prose.\n- plain bullet\n')).toEqual([]);
  });

  it('archive folder without a date prefix keeps the folder name as id and no archivedAt', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/archive/old-thing/proposal.md', '# x');
    await put(d, 'openspec/changes/archive/old-thing/tasks.md', '- [x] a\n');
    const r = await loadRepo(d);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]).toMatchObject({ id: 'old-thing', archived: true });
    expect(r.changes[0]!.archivedAt).toBeUndefined();
    const p = await loadProject(d);
    expect(p.changes[0]!.status).toBe('archived');
  });

  it('archive folder with date prefix splits id and date', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/archive/2026-01-02-my-change/proposal.md', '# x');
    const c = (await loadRepo(d)).changes[0]!;
    expect(c).toMatchObject({ id: 'my-change', archivedAt: '2026-01-02', archived: true });
  });

  it('active change and archived change with the same id do not break lookup of the active one', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/same/tasks.md', '- [ ] 1.1 do thing\n');
    await put(d, 'openspec/changes/archive/2026-01-02-same/tasks.md', '- [x] 1.1 do thing\n');
    const p = await loadProject(d);
    const t = findTask(p, 'same#1.1')!;
    expect(t.done).toBe(false);
  });

  it('hidden dirs under changes/ are ignored; files in changes/ are ignored', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/.hidden/tasks.md', '- [ ] a\n');
    await put(d, 'openspec/changes/README.md', 'hi');
    await put(d, 'openspec/changes/real/proposal.md', '# r');
    expect((await loadRepo(d)).changes.map((c) => c.id)).toEqual(['real']);
  });

  it('CRLF tasks.md and proposal.md parse the same as LF', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/c/proposal.md', '---\r\ntags: [security]\r\n---\r\n# c\r\n');
    await put(d, 'openspec/changes/c/tasks.md', '## 1. A\r\n- [x] 1.1 One\r\n- [ ] 1.2 Two\r\n');
    const c = (await loadRepo(d)).changes[0]!;
    expect(c.tags).toEqual(['security']);
    expect(c.tasks.map((t) => [t.number, t.text, t.done])).toEqual([['1.1', 'One', true], ['1.2', 'Two', false]]);
  });

  it('oversized tasks.md is skipped with a warning', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/c/proposal.md', '# c');
    await put(d, 'openspec/changes/c/tasks.md', '- [ ] a\n'.repeat(400_000));
    const r = await loadRepo(d);
    expect(r.warnings.some((w) => w.message.includes('larger than'))).toBe(true);
    expect(r.changes[0]!.tasks).toEqual([]);
  });
});

describe('parseTasks edge cases', () => {
  it('malformed lines are not tasks', () => {
    const src = ['- [] no space', '- [  ] two spaces', '-[ ] no space after dash', '[ ] no bullet', '- [y] wrong mark', '- [ ]no space after box', '- [ ] ok'].join('\n');
    expect(parseTasks('c', src).map((x) => x.text)).toEqual(['ok']);
  });

  it('checkbox with empty text does not crash', () => {
    expect(() => parseTasks('c', '- [ ] \n- [x]\n')).not.toThrow();
  });

  it('nested/indented checkboxes, tabs, and * and + bullets are all picked up in file order', () => {
    const src = '- [ ] 1 Parent\n  - [x] 1.1 Child\n    - [ ] 1.1.1 Grandchild\n\t- [ ] tabbed\n* [ ] star\n+ [X] plus\n';
    const t = parseTasks('c', src);
    expect(t.map((x) => [x.number, x.text, x.done])).toEqual([
      ['1', 'Parent', false],
      ['1.1', 'Child', true],
      ['1.1.1', 'Grandchild', false],
      ['', 'tabbed', false],
      ['', 'star', false],
      ['', 'plus', true],
    ]);
    expect(new Set(t.map((x) => x.key)).size).toBe(6);
  });

  it('duplicate task texts get distinct, stable keys (#n suffix); case/whitespace-insensitive', () => {
    const a = parseTasks('c', '- [ ] Write tests\n- [ ] write   TESTS\n- [ ] Other\n- [ ] Write tests\n');
    expect(a[0]!.key).not.toContain('#');
    expect(a[1]!.key).toBe(`${a[0]!.key}#1`);
    expect(a[3]!.key).toBe(`${a[0]!.key}#2`);
    expect(new Set(a.map((t) => t.key)).size).toBe(4);
    const b = parseTasks('c', '- [ ] New\n- [ ] Write tests\n- [ ] write   TESTS\n- [ ] Other\n- [ ] Write tests\n');
    expect(b.slice(1).map((t) => t.key)).toEqual(a.map((t) => t.key));
  });

  it('same text in different changes yields different keys', () => {
    expect(parseTasks('a', '- [ ] x\n')[0]!.key).not.toBe(parseTasks('b', '- [ ] x\n')[0]!.key);
  });

  it('ticking a checkbox does not change the key; editing the text does', () => {
    expect(parseTasks('c', '- [ ] 1.1 Thing\n')[0]!.key).toBe(parseTasks('c', '- [x] 1.1 Thing\n')[0]!.key);
    expect(parseTasks('c', '- [ ] Thing\n')[0]!.key).not.toBe(parseTasks('c', '- [ ] Thing 2\n')[0]!.key);
  });

  it('tier hint is removed from the text and does not affect the key', () => {
    const a = parseTasks('c', '- [ ] Do it [tier:Heavy]\n')[0]!;
    expect(a).toMatchObject({ text: 'Do it', tierHint: 'heavy' });
    expect(a.key).toBe(parseTasks('c', '- [ ] Do it\n')[0]!.key);
  });

  it('tilde fences and unclosed fences hide checkboxes', () => {
    expect(parseTasks('c', '~~~\n- [ ] hidden\n~~~\n- [ ] shown\n').map((t) => t.text)).toEqual(['shown']);
    expect(parseTasks('c', '- [ ] before\n```\n- [ ] hidden forever\n')).toHaveLength(1);
  });

  it('records 1-based line numbers and sections', () => {
    const t = parseTasks('c', '# T\n\n## Sec A\n- [ ] one\n\n### Sub\n- [ ] two\n');
    expect(t.map((x) => [x.line, x.section])).toEqual([[4, 'Sec A'], [7, 'Sub']]);
  });

  it('extracts backtick paths, ignores URLs', () => {
    const t = parseTasks('c', '- [ ] Edit `src/a.ts`, `./b/c.md` and `https://x.y/z` and `foo`\n')[0]!;
    expect(t.paths).toEqual(['src/a.ts', 'b/c.md']);
  });
});

describe('parseDeltas', () => {
  it('counts ADDED/MODIFIED/REMOVED requirements per kind', () => {
    const src = '## ADDED Requirements\n### Requirement: A\n### Requirement: B\n## MODIFIED Requirements\n### Requirement: C\n## REMOVED Requirements\n### Requirement: D\n';
    expect(parseDeltas('cap', src)).toEqual([
      { capability: 'cap', kind: 'added', count: 2 },
      { capability: 'cap', kind: 'modified', count: 1 },
      { capability: 'cap', kind: 'removed', count: 1 },
    ]);
  });

  it('RENAMED: counts FROM/TO pairs once each', () => {
    const src = '## RENAMED Requirements\n- FROM: `### Requirement: Old`\n- TO: `### Requirement: New`\n- FROM: `### Requirement: Old2`\n- TO: `### Requirement: New2`\n';
    expect(parseDeltas('cap', src)).toEqual([{ capability: 'cap', kind: 'renamed', count: 2 }]);
  });

  it('RENAMED section with no entries reports count 0; headings after another H2 stop counting', () => {
    expect(parseDeltas('c', '## RENAMED Requirements\n')).toEqual([{ capability: 'c', kind: 'renamed', count: 0 }]);
    expect(parseDeltas('c', '## ADDED Requirements\n### Requirement: A\n## Notes\n### Requirement: not counted\n')).toEqual([{ capability: 'c', kind: 'added', count: 1 }]);
  });

  it('is case-insensitive, handles CRLF, and ignores a full spec (no delta headers)', () => {
    expect(parseDeltas('c', '## added requirements\r\n### requirement: a\r\n')).toEqual([{ capability: 'c', kind: 'added', count: 1 }]);
    expect(parseDeltas('c', '## Requirements\n### Requirement: A\n')).toEqual([]);
  });

  it('RENAMED delta in a repo shows up in the change and drives a delta_any rule', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/c/proposal.md', '# c');
    await put(d, 'openspec/changes/c/tasks.md', '- [ ] x\n');
    await put(d, 'openspec/changes/c/specs/cap/spec.md', '## RENAMED Requirements\n- FROM: `### Requirement: A`\n- TO: `### Requirement: B`\n');
    await put(d, '.specsquad/routing.yaml', POLICY_HEAD + 'rules:\n  - tier: b\n    when: { delta_any: [renamed] }\n');
    const p = await loadProject(d);
    expect(p.changes[0]!.deltas).toEqual([{ capability: 'cap', kind: 'renamed', count: 1 }]);
    expect(p.changes[0]!.tasks[0]!.routing).toMatchObject({ tier: 'b', source: 'rule' });
  });
});

describe('parseTags', () => {
  it('front matter inline list, with quotes and case', () => {
    expect(parseTags('---\ntags: ["Security", \'db\', API]\n---\n')).toEqual(['security', 'db', 'api']);
  });
  it('front matter block list', () => {
    expect(parseTags('---\ntags:\n  - security\n  - db\ntitle: x\n---\n# t\n')).toEqual(['security', 'db']);
  });
  it('"Tags:" and "**Tags:**" body lines, both bold placements', () => {
    expect(parseTags('# t\n\nTags: a, b\n')).toEqual(['a', 'b']);
    expect(parseTags('# t\n\n**Tags:** a, b\n')).toEqual(['a', 'b']);
    expect(parseTags('# t\n\n**Tags**: a, b\n')).toEqual(['a', 'b']);
  });
  it('both front matter and body line are merged and de-duplicated', () => {
    expect(parseTags('---\ntags: [a, b]\n---\n**Tags:** b, c\n')).toEqual(['a', 'b', 'c']);
  });
  it('invalid tags are dropped; no tags gives []', () => {
    expect(parseTags('Tags: ok, has space, UPPER_x, -bad, ' + 'x'.repeat(50))).toEqual(['ok', 'upper_x']);
    expect(parseTags('# nothing here')).toEqual([]);
    expect(parseTags('')).toEqual([]);
  });
  it('front matter that is never closed does not crash', () => {
    expect(() => parseTags('---\ntags: [a]\nno end')).not.toThrow();
  });
  it('tags drive routing through a tag_any rule (repo-level)', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/c/proposal.md', '# c\n**Tags:** risky\n');
    await put(d, 'openspec/changes/c/tasks.md', '- [ ] x\n');
    await put(d, '.specsquad/routing.yaml', POLICY_HEAD + 'rules:\n  - tier: b\n    when: { tag_any: [RISKY] }\n');
    const p = await loadProject(d);
    expect(p.changes[0]!.tasks[0]!.routing).toMatchObject({ tier: 'b', source: 'rule' });
  });
});

describe('policy edge cases', () => {
  it('invalid YAML syntax gives an error with a line and no policy', () => {
    const r = parsePolicy('version: 1\ntiers: [unclosed\n');
    expect(r.policy).toBeUndefined();
    expect(errors(r.issues).length).toBeGreaterThan(0);
    expect(r.issues[0]!.line).toBeGreaterThan(0);
  });
  it('empty file and non-mapping documents are errors, not crashes', () => {
    for (const src of ['', '# only a comment\n', '- a\n- b\n', '42', 'null']) {
      const r = parsePolicy(src);
      expect(r.policy, JSON.stringify(src)).toBeUndefined();
      expect(errors(r.issues).length).toBeGreaterThan(0);
    }
  });
  it('duplicate keys are rejected', () => {
    const r = parsePolicy('version: 1\nversion: 1\ndefault: a\ntiers:\n  a: { model: sonnet, effort: low }\n');
    expect(r.policy).toBeUndefined();
    expect(r.issues[0]!.message).toMatch(/unique|duplicate/i);
    const r2 = parsePolicy('version: 1\ndefault: a\ntiers:\n  a: { model: sonnet, effort: low }\n  a: { model: opus, effort: low }\n');
    expect(r2.policy).toBeUndefined();
  });
  it('unknown keys are rejected at top level, in tiers, in when, in rules and in review/limits', () => {
    const bad = [
      POLICY_HEAD + 'extra: 1\n',
      'version: 1\ndefault: a\ntiers:\n  a: { model: sonnet, effort: low, color: red }\n',
      POLICY_HEAD + 'rules:\n  - tier: b\n    when: { text_any: [x], bogus: 1 }\n',
      POLICY_HEAD + 'rules:\n  - tier: b\n    flavour: x\n    when: { text_any: [x] }\n',
      POLICY_HEAD + 'limits: { max_parallel: 2, other: 1 }\n',
      POLICY_HEAD + 'review: { after_tiers: [b], reviewer: b, extra: 1 }\n',
    ];
    for (const src of bad) {
      const r = parsePolicy(src);
      expect(r.policy, src).toBeUndefined();
      expect(errors(r.issues).length).toBeGreaterThan(0);
    }
  });
  it('rule with empty/absent when, or an empty condition list, is an error', () => {
    for (const w of ['{}', '{ text_any: [] }', '{ paths_any: [] }']) {
      const r = parsePolicy(POLICY_HEAD + `rules:\n  - tier: b\n    when: ${w}\n`);
      expect(r.policy, w).toBeUndefined();
      expect(errors(r.issues).length).toBeGreaterThan(0);
    }
    expect(parsePolicy(POLICY_HEAD + 'rules:\n  - tier: b\n    when:\n').policy).toBeUndefined();
    expect(parsePolicy(POLICY_HEAD + 'rules:\n  - tier: b\n').policy).toBeUndefined();
  });
  it('review referencing an unknown tier is an error pointing at the right path', () => {
    const r = parsePolicy(POLICY_HEAD + 'review:\n  after_tiers: [b, zzz]\n  reviewer: nope\n');
    expect(r.policy).toBeUndefined();
    const paths = r.issues.map((i) => i.path);
    expect(paths).toContain('review.after_tiers.1');
    expect(paths).toContain('review.reviewer');
    expect(r.issues.find((i) => i.path === 'review.reviewer')!.message).toContain('unknown tier');
  });
  it('rule referencing an unknown tier is an error', () => {
    const r = parsePolicy(POLICY_HEAD + 'rules:\n  - tier: ghost\n    when: { text_any: [x] }\n');
    expect(r.issues[0]).toMatchObject({ path: 'rules.0.tier' });
  });
  it('bad version / effort / model / max_parallel values', () => {
    expect(parsePolicy(POLICY_HEAD.replace('version: 1', 'version: 2')).policy).toBeUndefined();
    expect(parsePolicy(POLICY_HEAD.replace('effort: high', 'effort: extreme')).policy).toBeUndefined();
    expect(parsePolicy(POLICY_HEAD.replace('model: opus', 'model: gpt-4')).policy).toBeUndefined();
    expect(parsePolicy(POLICY_HEAD + 'limits: { max_parallel: 0 }\n').policy).toBeUndefined();
    expect(parsePolicy(POLICY_HEAD + 'limits: { max_parallel: 1.5 }\n').policy).toBeUndefined();
    expect(parsePolicy('version: 1\ndefault: a\ntiers: {}\n').policy).toBeUndefined();
  });
  it('multi-line description is rejected (agent-file injection)', () => {
    const r = parsePolicy('version: 1\ndefault: a\ntiers:\n  a: { model: sonnet, effort: low, description: "x\\ntools: Bash" }\n');
    expect(r.policy).toBeUndefined();
  });
  it('YAML alias bomb does not hang or crash', () => {
    const lines = ['a0: &a0 [x, x, x, x, x, x, x, x, x, x]'];
    for (let i = 1; i < 12; i++) lines.push(`a${i}: &a${i} [${Array(10).fill('*a' + (i - 1)).join(', ')}]`);
    const t = Date.now();
    const r = parsePolicy(lines.join('\n') + '\n');
    expect(r.policy).toBeUndefined();
    expect(Date.now() - t).toBeLessThan(3000);
  });
  it('custom YAML tags are not evaluated', () => {
    const r = parsePolicy('version: !!js/function "function(){}"\ndefault: a\ntiers: {}\n');
    expect(r.policy).toBeUndefined();
  });
  it('warnings: effort max, model inherit, xhigh on 4-6, legacy models; still valid', () => {
    const r = parsePolicy(
      'version: 1\ndefault: a\ntiers:\n' +
        '  a: { model: sonnet, effort: max }\n' +
        '  b: { model: inherit, effort: low }\n' +
        '  c: { model: claude-opus-4-6, effort: xhigh }\n' +
        '  d: { model: claude-3-haiku-20240307, effort: low }\n',
    );
    expect(r.policy).toBeDefined();
    expect(errors(r.issues)).toEqual([]);
    const by = Object.fromEntries(r.issues.map((i) => [i.path, i.message]));
    expect(by['tiers.a']).toContain('max');
    expect(by['tiers.b']).toContain('inherit');
    expect(by['tiers.c']).toContain('xhigh');
    expect(by['tiers.d']).toContain('effort');
    expect(r.issues.every((i) => i.severity === 'warning')).toBe(true);
  });
  it('a clean policy has no warnings', () => {
    expect(parsePolicy(POLICY_HEAD).issues).toEqual([]);
  });
  it('loadPolicy: missing file -> builtin; directory at path -> error; file -> source file', async () => {
    const d = await tmp();
    expect((await loadPolicy(d)).source).toBe('builtin');
    await put(d, '.specsquad/routing.yaml', POLICY_HEAD);
    const r = await loadPolicy(d);
    expect(r.source).toBe('file');
    expect(r.policy!.default).toBe('a');
    const d2 = await tmp();
    await mkdir(path.join(d2, '.specsquad/routing.yaml'), { recursive: true });
    const r2 = await loadPolicy(d2);
    expect(r2.policy).toBeUndefined();
    expect(errors(r2.issues)[0]!.message).toContain('not a regular file');
  });
  it('loadProject throws PolicyError (with issue text) on an invalid policy file', async () => {
    const d = await tmp();
    await put(d, '.specsquad/routing.yaml', 'version: 9\n');
    await expect(loadProject(d)).rejects.toThrow(/routing policy is invalid/);
  });
  it('CRLF policy file parses', () => {
    expect(parsePolicy(POLICY_HEAD.replace(/\n/g, '\r\n')).policy).toBeDefined();
  });
});

describe('routing precedence and rule semantics', () => {
  async function routeOf(policyTail: string, tasks: string, proposal = '# c') {
    const d = await tmp();
    await put(d, 'openspec/changes/c/proposal.md', proposal);
    await put(d, 'openspec/changes/c/tasks.md', tasks);
    await put(d, '.specsquad/routing.yaml', POLICY_HEAD + policyTail);
    const p = await loadProject(d);
    return p.changes[0]!.tasks.map((t) => t.routing);
  }
  it('first matching rule wins; conditions in a rule are ANDed; list members ORed', async () => {
    const [r] = await routeOf('rules:\n  - tier: a\n    when: { text_any: [alpha, beta], tag_any: [nope] }\n  - tier: b\n    when: { text_any: [beta] }\n', '- [ ] do beta\n');
    expect(r).toMatchObject({ tier: 'b', ruleIndex: 1 });
  });
  it('text_any matches whole words only, case-insensitively, and treats regex chars literally', async () => {
    const rs = await routeOf('rules:\n  - tier: b\n    when: { text_any: ["c++", auth] }\n', '- [ ] Author the doc\n- [ ] Fix AUTH flow\n- [ ] port to c++ now\n- [ ] reauth\n');
    expect(rs.map((r) => r.tier)).toEqual(['a', 'b', 'b', 'a']);
  });
  it('text_any also matches the section heading', async () => {
    const [r] = await routeOf('rules:\n  - tier: b\n    when: { text_any: [security] }\n', '## Security work\n- [ ] plain task\n');
    expect(r!.tier).toBe('b');
  });
  it('tier hint to an unknown tier is ignored, falls through to rules/default', async () => {
    const [r] = await routeOf('', '- [ ] x [tier:ghost]\n');
    expect(r).toMatchObject({ tier: 'a', source: 'default' });
  });
  it('size rule min_tasks', async () => {
    const tail = 'rules:\n  - tier: b\n    when: { size: { min_tasks: 3 } }\n';
    expect((await routeOf(tail, '- [ ] 1\n- [ ] 2\n'))[0]!.tier).toBe('a');
    expect((await routeOf(tail, '- [ ] 1\n- [ ] 2\n- [ ] 3\n'))[0]!.tier).toBe('b');
  });
  it('paths_any matches design.md paths and task paths including dot-directories', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/c/proposal.md', '# c');
    await put(d, 'openspec/changes/c/design.md', 'touch `db/migrations/001.sql`');
    await put(d, 'openspec/changes/c/tasks.md', '- [ ] x\n- [ ] edit `.github/workflows/ci.yml`\n');
    await put(d, '.specsquad/routing.yaml', POLICY_HEAD + 'rules:\n  - tier: b\n    when: { paths_any: ["db/migrations/**", ".github/**"] }\n');
    const p = await loadProject(d);
    expect(p.changes[0]!.tasks.map((t) => t.routing.tier)).toEqual(['b', 'b']);
  });
  it('[tier:constructor] / [tier:tostring] hint does not resolve to Object.prototype members', async () => {
    const rs = await routeOf('', '- [ ] x [tier:constructor]\n- [ ] y [tier:tostring]\n');
    for (const r of rs) expect(r.model, r.reason).toMatch(/^(sonnet|opus)$/);
  });
});

describe('decisions edge cases', () => {
  it('non-JSON line (merge conflict marker) is skipped with a warning; valid lines still apply', async () => {
    const d = await tmp();
    const good1 = JSON.stringify({ ts: '2026-01-01T00:00:01.000Z', by: 'a', kind: 'override', taskKey: 'k1', tier: 'light' });
    const good2 = JSON.stringify({ ts: '2026-01-01T00:00:02.000Z', by: 'a', kind: 'override', taskKey: 'k2', tier: 'heavy' });
    await put(d, '.specsquad/decisions.jsonl', `${good1}\n<<<<<<< HEAD\n=======\n>>>>>>> branch\n${good2}\n`);
    const s = await readDecisions(d);
    expect(s.records).toHaveLength(2);
    expect(s.overrides.get('k1')!.tier).toBe('light');
    expect(s.overrides.get('k2')!.tier).toBe('heavy');
    expect(s.warnings.map((w) => w.line)).toEqual([2, 3, 4]);
    expect(s.warnings[0]!.message).toContain('not JSON');
  });
  it('schema-invalid records (unknown key, bad kind, bad tier, non-objects) are skipped with warnings', async () => {
    const d = await tmp();
    const lines = [
      JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', by: 'a', kind: 'override', taskKey: 'k', tier: 'light', evil: 1 }),
      JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', by: 'a', kind: 'delete' }),
      JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', by: 'a', kind: 'override', taskKey: 'k', tier: '../x' }),
      'null',
      '[]',
      '42',
    ];
    await put(d, '.specsquad/decisions.jsonl', lines.join('\n') + '\n');
    const s = await readDecisions(d);
    expect(s.records).toEqual([]);
    expect(s.warnings).toHaveLength(6);
  });
  it('CRLF line endings and blank lines are fine', async () => {
    const d = await tmp();
    const a = JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', by: 'a', kind: 'override', taskKey: 'k', tier: 'light' });
    await put(d, '.specsquad/decisions.jsonl', `${a}\r\n\r\n${a}\r\n`);
    const s = await readDecisions(d);
    expect(s.records).toHaveLength(2);
    expect(s.warnings).toEqual([]);
  });
  it('appending when the file has no trailing newline keeps both records on separate lines', async () => {
    const d = await tmp();
    const a = JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', by: 'a', kind: 'override', taskKey: 'k1', tier: 'light' });
    await put(d, '.specsquad/decisions.jsonl', a); // no trailing \n
    await appendDecision(d, { by: 'b', kind: 'override', taskKey: 'k2', tier: 'heavy' });
    const raw = await readFile(path.join(d, '.specsquad/decisions.jsonl'), 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(2);
    const s = await readDecisions(d);
    expect(s.warnings).toEqual([]);
    expect(s.records).toHaveLength(2);
    expect(s.overrides.get('k1')!.tier).toBe('light');
    expect(s.overrides.get('k2')!.tier).toBe('heavy');
  });
  it('append creates the file and .specsquad dir, one JSON line ending in newline', async () => {
    const d = await tmp();
    await appendDecision(d, { by: 'x', kind: 'clear', taskKey: 'k' });
    const raw = await readFile(path.join(d, '.specsquad/decisions.jsonl'), 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    expect(raw.trim().split('\n')).toHaveLength(1);
  });
  it('appendDecision rejects invalid records (bad tier, too-long reason) without writing', async () => {
    const d = await tmp();
    await expect(appendDecision(d, { by: 'x', kind: 'override', taskKey: 'k', tier: 'Bad Tier' })).rejects.toThrow();
    await expect(appendDecision(d, { by: 'x', kind: 'run', reason: 'r'.repeat(501) })).rejects.toThrow();
    await expect(readFile(path.join(d, '.specsquad/decisions.jsonl'), 'utf8')).rejects.toThrow();
  });
  it('last override wins; a review fail after pass un-reviews', async () => {
    const d = await tmp();
    await appendDecision(d, { by: 'a', kind: 'override', taskKey: 'k', tier: 'light' });
    await appendDecision(d, { by: 'a', kind: 'override', taskKey: 'k', tier: 'heavy' });
    await appendDecision(d, { by: 'a', kind: 'review', changeId: 'c', outcome: 'pass' });
    let s = await readDecisions(d);
    expect(s.overrides.get('k')!.tier).toBe('heavy');
    expect(s.reviewed.has('c')).toBe(true);
    await appendDecision(d, { by: 'a', kind: 'review', changeId: 'c', outcome: 'fail' });
    s = await readDecisions(d);
    expect(s.reviewed.has('c')).toBe(false);
  });
  it('a corrupt decisions line shows up as a project warning', async () => {
    const d = await tmp();
    await put(d, '.specsquad/decisions.jsonl', 'garbage\n');
    const p = await loadProject(d);
    expect(p.warnings.some((w) => w.file === '.specsquad/decisions.jsonl' && w.line === 1)).toBe(true);
  });
});

describe('status derivation and queue', () => {
  async function repo(policyTail: string, changes: Record<string, string>) {
    const d = await tmp();
    for (const [id, tasks] of Object.entries(changes)) {
      await put(d, `openspec/changes/${id}/proposal.md`, `# ${id}`);
      await put(d, `openspec/changes/${id}/tasks.md`, tasks);
    }
    await put(d, '.specsquad/routing.yaml', POLICY_HEAD + policyTail);
    return d;
  }
  const status = (p: Awaited<ReturnType<typeof loadProject>>) => Object.fromEntries(p.changes.map((c) => [c.id, c.status]));
  const RISKY = 'rules:\n  - tier: b\n    when: { text_any: [risky] }\nreview: { after_tiers: [b], reviewer: b }\n';

  it('all tasks done with a review-tier task -> review; otherwise done directly', async () => {
    const d = await repo(RISKY, { risky: '- [x] risky thing\n- [x] other\n', calm: '- [x] calm thing\n' });
    expect(status(await loadProject(d))).toEqual({ risky: 'review', calm: 'done' });
  });
  it('no review section means done even with high tiers', async () => {
    const d = await repo('rules:\n  - tier: b\n    when: { text_any: [risky] }\n', { risky: '- [x] risky\n' });
    expect(status(await loadProject(d))).toEqual({ risky: 'done' });
  });
  it('a failed review puts the change back in review; a pass then fixes it', async () => {
    const d = await repo(RISKY, { risky: '- [x] risky\n' });
    await appendDecision(d, { by: 't', kind: 'review', changeId: 'risky', outcome: 'pass' });
    expect(status(await loadProject(d))).toEqual({ risky: 'done' });
    await appendDecision(d, { by: 't', kind: 'review', changeId: 'risky', outcome: 'fail' });
    expect(status(await loadProject(d))).toEqual({ risky: 'review' });
  });
  it('review need is judged on the tier after overrides', async () => {
    const d = await repo('review: { after_tiers: [b], reviewer: b }\n', { c: '- [x] plain\n' });
    expect(status(await loadProject(d))).toEqual({ c: 'done' });
    const p = await loadProject(d);
    await appendDecision(d, { by: 't', kind: 'override', taskKey: p.changes[0]!.tasks[0]!.key, tier: 'b' });
    expect(status(await loadProject(d))).toEqual({ c: 'review' });
  });
  it('a review pass only counts for the matching change id', async () => {
    const d = await repo(RISKY, { one: '- [x] risky\n', two: '- [x] risky\n' });
    await appendDecision(d, { by: 't', kind: 'review', changeId: 'one', outcome: 'pass' });
    expect(status(await loadProject(d))).toEqual({ one: 'done', two: 'review' });
  });
  it('unticking a task in a done change moves it back to in_progress', async () => {
    const d = await repo('', { c: '- [x] a\n- [x] b\n' });
    expect(status(await loadProject(d))).toEqual({ c: 'done' });
    await put(d, 'openspec/changes/c/tasks.md', '- [x] a\n- [ ] b\n');
    expect(status(await loadProject(d))).toEqual({ c: 'in_progress' });
  });
  it('changes in review/done/proposed are never queued', async () => {
    const d = await repo(RISKY, { risky: '- [x] risky\n', calm: '- [x] calm\n' });
    await put(d, 'openspec/changes/idea/proposal.md', '# idea');
    expect((await loadProject(d)).queue).toEqual([]);
  });
  it('max_parallel=1: only the in-progress change is queued, ready ones wait', async () => {
    const d = await repo('limits: { max_parallel: 1 }\n', { a: '- [x] one\n- [ ] two\n', b: '- [ ] one\n', c: '- [ ] one\n' });
    expect((await loadProject(d)).queue.map((e) => e.changeId)).toEqual(['a']);
  });
  it('max_parallel=1 with nothing in progress: exactly one ready change, lowest id', async () => {
    const d = await repo('limits: { max_parallel: 1 }\n', { b: '- [ ] one\n', a: '- [ ] one\n', c: '- [ ] one\n' });
    expect((await loadProject(d)).queue.map((e) => e.changeId)).toEqual(['a']);
  });
  it('max_parallel=2 with one in progress admits exactly one ready change', async () => {
    const d = await repo('limits: { max_parallel: 2 }\n', { a: '- [x] one\n- [ ] two\n', b: '- [ ] one\n', c: '- [ ] one\n' });
    const q = (await loadProject(d)).queue;
    expect(q.map((e) => e.changeId)).toEqual(['a', 'b']);
    expect(q.map((e) => e.rank)).toEqual([1, 2]);
    expect(q[1]!.reason).toContain('2 of max 2');
  });
  it('more in-progress than max_parallel: all in-progress still queued, no ready ones', async () => {
    const d = await repo('limits: { max_parallel: 1 }\n', { a: '- [x] 1\n- [ ] 2\n', b: '- [x] 1\n- [ ] 2\n', c: '- [ ] 1\n' });
    expect((await loadProject(d)).queue.map((e) => e.changeId)).toEqual(['a', 'b']);
  });
  it('no limits section: every ready change is queued', async () => {
    const d = await repo('', { a: '- [ ] 1\n', b: '- [ ] 1\n', c: '- [ ] 1\n', d: '- [ ] 1\n', e: '- [ ] 1\n' });
    expect((await loadProject(d)).queue).toHaveLength(5);
  });
  it('the queue entry is the first unchecked task in file order', async () => {
    const d = await repo('', { a: '- [x] 1\n- [ ] 2\n- [ ] 3\n' });
    expect((await loadProject(d)).queue[0]!.task.text).toBe('2');
  });
  it('buildQueue on empty input', () => {
    expect(buildQueue([], { version: 1, default: 'a', tiers: { a: { model: 'sonnet', effort: 'low' } }, rules: [] })).toEqual([]);
  });
});

describe('findTask', () => {
  it('ambiguous prefix returns undefined; unique prefix works; bad number returns undefined', async () => {
    const d = await tmp();
    await cp(FIXTURE, d, { recursive: true });
    const p = await loadProject(d);
    expect(findTask(p, 'add-auth')).toBeUndefined();
    expect(findTask(p, '')).toBeUndefined();
    const t = findTask(p, 'add-auth#1.3')!;
    expect(findTask(p, t.key.slice(0, -1))).toBe(t);
    expect(findTask(p, 'add-auth#99')).toBeUndefined();
    expect(findTask(p, 'add-auth#abc')).toBeUndefined();
    expect(findTask(p, '#1.1')).toBeUndefined();
  });
  it('tasks without numbers cannot be addressed by number but can by key', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/c/tasks.md', '- [ ] no number\n');
    const p = await loadProject(d);
    expect(findTask(p, 'c#1')).toBeUndefined();
    expect(findTask(p, p.changes[0]!.tasks[0]!.key)).toBeDefined();
  });
  it('duplicate numbers in one change: number lookup returns the first', async () => {
    const d = await tmp();
    await put(d, 'openspec/changes/c/tasks.md', '- [ ] 1.1 first\n- [ ] 1.1 second\n');
    const p = await loadProject(d);
    expect(findTask(p, 'c#1.1')!.text).toBe('first');
  });
});
