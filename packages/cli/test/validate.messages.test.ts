/**
 * Golden output of `specsquad validate` for invalid policies, run against the built CLI.
 * The messages are the ones full `zod` produced before core moved to `zod/mini`; the bundle for
 * the CLI must keep them identical (English zod messages, same paths, same line numbers).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));
const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function repoWith(policy: string): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), 'specsquad-msg-'));
  dirs.push(d);
  await cp(FIXTURE, d, { recursive: true });
  await mkdir(path.join(d, '.specsquad'), { recursive: true });
  await writeFile(path.join(d, '.specsquad', 'routing.yaml'), policy);
  return d;
}
const validate = (cwd: string, ...extra: string[]) => spawnSync(process.execPath, [CLI, 'validate', ...extra, '--cwd', cwd], { encoding: 'utf8' });

describe('validate: zod messages stay stable', () => {
  it('schema errors: types, unknown keys, bounds, ints, refinements, glob problems', async () => {
    const d = await repoWith(`version: 1
default: nope
tiers:
  a:
    model: opus
    effort: nope
    extra: 1
  constructor:
    model: sonnet
    effort: low
rules:
  - tier: a
    when: {}
  - tier: ghost
    when:
      paths_any: ["a/{b,c}", "x*y*z"]
      size: { min_tasks: -1, max_tasks: 1.5 }
review:
  after_tiers: []
  reviewer: a
limits: { max_parallel: 99 }
`);
    const r = validate(d);
    expect(r.status).toBe(1);
    expect(r.stdout.trimEnd().split('\n')).toEqual([
      '.specsquad/routing.yaml: invalid',
      '  error: line 6: tiers.a.effort: Invalid option: expected one of "low"|"medium"|"high"|"xhigh"|"max"',
      '  error: line 5: tiers.a: Unrecognized key: "extra"',
      '  error: line 9: tiers.constructor: Invalid key in record',
      '  error: line 13: rules.0.when: a rule needs at least one condition',
      '  error: line 16: rules.1.when.paths_any.0: glob "a/{b,c}": braces, extglobs and negation are not supported',
      '  error: line 16: rules.1.when.paths_any.1: glob "x*y*z": segment "x*y*z" has more than one "*" (use "**" as a whole segment)',
      '  error: line 17: rules.1.when.size.min_tasks: Too small: expected number to be >=0',
      '  error: line 17: rules.1.when.size.max_tasks: Invalid input: expected int, received number',
      '  error: line 19: review.after_tiers: Too small: expected array to have >=1 items',
      '  error: line 21: limits.max_parallel: Too big: expected number to be <=50',
    ]);
  });

  it('unknown and reserved tier names are reported with their own messages', async () => {
    const d = await repoWith(`version: 1
default: toString
tiers:
  a:
    model: opus
    effort: high
rules:
  - tier: ghost
    when:
      text_any: [x]
review:
  after_tiers: [a, phantom]
  reviewer: __proto__
`);
    const r = validate(d);
    expect(r.status).toBe(1);
    expect(r.stdout.trimEnd().split('\n')).toEqual([
      '.specsquad/routing.yaml: invalid',
      '  error: line 2: default: tier names are lowercase letters, digits and dashes (max 32)',
      '  error: line 2: default: this tier name is reserved',
      '  error: line 13: review.reviewer: tier names are lowercase letters, digits and dashes (max 32)',
      '  error: line 13: review.reviewer: this tier name is reserved',
      '  error: line 2: default: unknown tier "toString"',
      '  error: line 8: rules.0.tier: unknown tier "ghost"',
      '  error: line 12: review.after_tiers.1: unknown tier "phantom"',
      '  error: line 13: review.reviewer: unknown tier "__proto__"',
    ]);
  });

  it('a lowercase reserved name (constructor) is rejected as default and in rules', async () => {
    const d = await repoWith(`version: 1
default: constructor
tiers:
  a: { model: opus, effort: high }
`);
    const r = validate(d, '--json');
    expect(r.status).toBe(1);
    const msgs = JSON.parse(r.stdout).issues.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`);
    expect(msgs).toContain('default: this tier name is reserved');
    expect(msgs).toContain('default: unknown tier "constructor"');
  });

  it('empty tiers: "define at least one tier"', async () => {
    const d = await repoWith('version: 1\ndefault: a\ntiers: {}\n');
    const r = validate(d);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('line 3: tiers: define at least one tier');
  });

  it('rules default to [] and a minimal policy validates', async () => {
    const d = await repoWith('version: 1\ndefault: a\ntiers:\n  a: { model: opus, effort: high }\n');
    const r = validate(d, '--json');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ ok: true, source: 'file', issues: [] });
  });

  it('Windows line endings keep the same line numbers', async () => {
    const d = await repoWith('version: 1\r\ndefault: a\r\ntiers:\r\n  a: { model: opus, effort: bogus }\r\n');
    const r = validate(d);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('line 4: tiers.a.effort: Invalid option: expected one of');
  });
});
