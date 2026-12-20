/**
 * Parity between the current zod/mini schemas and the full-zod schemas from before the migration
 * (kept verbatim in fixtures/legacy-zod). Same input must give the same success flag, the same
 * parsed data, and the same issues (path, message, code).
 */
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { policySchema, globProblem } from '../src/policy/schema.js';
import { appendDecision, readDecisions } from '../src/decisions/store.js';
import { policySchema as legacyPolicy } from './fixtures/legacy-zod/schema.js';
import { legacyRecordSchema } from './fixtures/legacy-zod/decisions.js';
import { mkdtempRealSync } from '@test/tmp';

type Issue = { path: PropertyKey[]; message: string; code: string };
const norm = (r: { success: boolean; data?: unknown; error?: { issues: Issue[] } }) =>
  r.success
    ? { success: true, data: JSON.parse(JSON.stringify(r.data)) }
    : { success: false, issues: r.error!.issues.map((i) => ({ path: i.path.map(String), message: i.message, code: i.code })) };

const tier = { model: 'sonnet', effort: 'medium' };
const base = (extra: Record<string, unknown> = {}) => ({ version: 1, default: 'a', tiers: { a: tier }, ...extra });
const longStr = (n: number) => 'x'.repeat(n);

const cases: [string, unknown][] = [
  ['minimal valid', base()],
  ['rules omitted gets []', base()],
  ['rules explicit undefined', base({ rules: undefined })],
  ['rules null', base({ rules: null })],
  ['rules 501', base({ rules: Array.from({ length: 501 }, () => ({ tier: 'a', when: { text_any: ['x'] } })) })],
  ['rules 500', base({ rules: Array.from({ length: 500 }, () => ({ tier: 'a', when: { text_any: ['x'] } })) })],
  ['unknown top-level key', base({ extra: 1 })],
  ['unknown key in tier', base({ tiers: { a: { ...tier, nope: 1 } } })],
  ['unknown key in rule', base({ rules: [{ tier: 'a', when: { text_any: ['x'] }, nope: 1 }] })],
  ['unknown key in when', base({ rules: [{ tier: 'a', when: { text_any: ['x'], nope: 1 } }] })],
  ['unknown key in size', base({ rules: [{ tier: 'a', when: { size: { min_tasks: 1, nope: 1 } } }] })],
  ['unknown key in limits', base({ limits: { max_parallel: 2, z: 1 } })],
  ['unknown key in review', base({ review: { after_tiers: ['a'], reviewer: 'a', z: 1 } })],
  ['unknown key in prices entry', base({ prices: { sonnet: { input: 1, output: 2, z: 3 } } })],
  ['version 2', base({ version: 2 })],
  ['version missing', { default: 'a', tiers: { a: tier } }],
  ['not an object: string', 'hello'],
  ['not an object: null', null],
  ['not an object: array', []],
  ['not an object: number', 3],
  ['default unknown tier', base({ default: 'b' })],
  ['rule unknown tier', base({ rules: [{ tier: 'zz', when: { text_any: ['x'] } }] })],
  ['review unknown tiers', base({ review: { after_tiers: ['a', 'q'], reviewer: 'r' } })],
  ['review after_tiers empty', base({ review: { after_tiers: [], reviewer: 'a' } })],
  ['review valid', base({ review: { after_tiers: ['a'], reviewer: 'a' } })],
  ['tiers empty', base({ tiers: {} })],
  ['tiers array', base({ tiers: [] })],
  ['tiers null', base({ tiers: null })],
  ['tiers missing', { version: 1, default: 'a' }],
  ['reserved tier __proto__ (own key)', JSON.parse('{"version":1,"default":"a","tiers":{"a":{"model":"opus","effort":"low"},"__proto__":{"model":"opus","effort":"low"}}}')],
  ['reserved tier constructor', base({ tiers: { a: tier, constructor: tier } })],
  ['reserved default constructor', base({ default: 'constructor' })],
  ['reserved rule tier toString', base({ rules: [{ tier: 'toString', when: { text_any: ['x'] } }] })],
  ['reserved review reviewer valueOf', base({ review: { after_tiers: ['a'], reviewer: 'valueOf' } })],
  ['reserved hasOwnProperty tier key', base({ tiers: { a: tier, hasownproperty: tier } })],
  ['tier name uppercase', base({ tiers: { A: tier, a: tier } })],
  ['tier name starts with digit', base({ tiers: { '1a': tier, a: tier } })],
  ['tier name 33 chars', base({ tiers: { a: tier, ['a' + 'b'.repeat(32)]: tier } })],
  ['tier name 32 chars', base({ tiers: { a: tier, ['a' + 'b'.repeat(31)]: tier } })],
  ['tier name empty', base({ tiers: { a: tier, '': tier } })],
  ['default number', base({ default: 4 })],
  ['bad effort', base({ tiers: { a: { model: 'sonnet', effort: 'ultra' } } })],
  ['bad model', base({ tiers: { a: { model: 'gpt-4', effort: 'low' } } })],
  ['model full id', base({ tiers: { a: { model: 'claude-sonnet-5-5', effort: 'low' } } })],
  ['model id too short', base({ tiers: { a: { model: 'claude-', effort: 'low' } } })],
  ['model number', base({ tiers: { a: { model: 5, effort: 'low' } } })],
  ['model missing', base({ tiers: { a: { effort: 'low' } } })],
  ['description ok', base({ tiers: { a: { ...tier, description: 'Hello, world! 日本語 €5' } } })],
  ['description newline', base({ tiers: { a: { ...tier, description: 'a\nb' } } })],
  ['description bidi', base({ tiers: { a: { ...tier, description: 'a‮b' } } })],
  ['description 301', base({ tiers: { a: { ...tier, description: longStr(301) } } })],
  ['description 301 with newline (two issues?)', base({ tiers: { a: { ...tier, description: longStr(300) + '\n' } } })],
  ['description number', base({ tiers: { a: { ...tier, description: 5 } } })],
  ['rule without when', base({ rules: [{ tier: 'a' }] })],
  ['rule empty when', base({ rules: [{ tier: 'a', when: {} }] })],
  ['rule when all undefined', base({ rules: [{ tier: 'a', when: { text_any: undefined } }] })],
  ['rule when null condition', base({ rules: [{ tier: 'a', when: { text_any: null } }] })],
  ['rule when not object', base({ rules: [{ tier: 'a', when: 'x' }] })],
  ['rule name 81', base({ rules: [{ tier: 'a', name: longStr(81), when: { text_any: ['x'] } }] })],
  ['rule name 80', base({ rules: [{ tier: 'a', name: longStr(80), when: { text_any: ['x'] } }] })],
  ['text_any empty array', base({ rules: [{ tier: 'a', when: { text_any: [] } }] })],
  ['text_any empty string', base({ rules: [{ tier: 'a', when: { text_any: [''] } }] })],
  ['text_any 201 chars', base({ rules: [{ tier: 'a', when: { text_any: [longStr(201)] } }] })],
  ['text_any 101 items', base({ rules: [{ tier: 'a', when: { text_any: Array(101).fill('x') } }] })],
  ['text_any 100 items', base({ rules: [{ tier: 'a', when: { text_any: Array(100).fill('x') } }] })],
  ['text_any non-array', base({ rules: [{ tier: 'a', when: { text_any: 'x' } }] })],
  ['text_any non-string item', base({ rules: [{ tier: 'a', when: { text_any: [1, 'x', null] } }] })],
  ['tag_any empty', base({ rules: [{ tier: 'a', when: { tag_any: [] } }] })],
  ['tag_any 101', base({ rules: [{ tier: 'a', when: { tag_any: Array(101).fill('x') } }] })],
  ['delta_any valid', base({ rules: [{ tier: 'a', when: { delta_any: ['added', 'removed'] } }] })],
  ['delta_any bad', base({ rules: [{ tier: 'a', when: { delta_any: ['added', 'deleted'] } }] })],
  ['delta_any empty', base({ rules: [{ tier: 'a', when: { delta_any: [] } }] })],
  ['delta_any 1000 items', base({ rules: [{ tier: 'a', when: { delta_any: Array(1000).fill('added') } }] })],
  ['paths_any ok', base({ rules: [{ tier: 'a', when: { paths_any: ['src/**/*.ts', 'docs/*.md'] } }] })],
  ['paths_any empty', base({ rules: [{ tier: 'a', when: { paths_any: [] } }] })],
  ['paths_any empty string', base({ rules: [{ tier: 'a', when: { paths_any: [''] } }] })],
  ['paths_any 201', base({ rules: [{ tier: 'a', when: { paths_any: [longStr(201)] } }] })],
  ['paths_any 101', base({ rules: [{ tier: 'a', when: { paths_any: Array(101).fill('a') } }] })],
  ['paths_any non-string', base({ rules: [{ tier: 'a', when: { paths_any: [3] } }] })],
  ['paths_any glob problems', base({ rules: [{ tier: 'a', when: { paths_any: ['a*b*c', '../x', '/abs', 'a/{b,c}', '**/**/**/**/**/**/x', 'a\\b', 'x*(y)', '!neg', '[a-z]', '{1..99999}', 'a/{b/{c/{d,e}}}', '*'.repeat(50), 'a\0b'] } }] })],
  ['paths_any many problems', base({ rules: [{ tier: 'a', when: { paths_any: ['a*b*c', '(x)', 'ok'] } }] })],
  ['paths_any too long and problem', base({ rules: [{ tier: 'a', when: { paths_any: ['{' + longStr(300)] } }] })],
  ['size valid', base({ rules: [{ tier: 'a', when: { size: { min_tasks: 0, max_tasks: 5, min_deltas: 1, max_deltas: 2 } } }] })],
  ['size empty object', base({ rules: [{ tier: 'a', when: { size: {} } }] })],
  ['size negative', base({ rules: [{ tier: 'a', when: { size: { min_tasks: -1 } } }] })],
  ['size float', base({ rules: [{ tier: 'a', when: { size: { max_tasks: 1.5 } } }] })],
  ['size string', base({ rules: [{ tier: 'a', when: { size: { max_tasks: '3' } } }] })],
  ['size NaN', base({ rules: [{ tier: 'a', when: { size: { max_tasks: NaN } } }] })],
  ['size Infinity', base({ rules: [{ tier: 'a', when: { size: { max_tasks: Infinity } } }] })],
  ['size 2**60 (unsafe int)', base({ rules: [{ tier: 'a', when: { size: { max_tasks: 2 ** 60 } } }] })],
  ['size -0', base({ rules: [{ tier: 'a', when: { size: { min_tasks: -0 } } }] })],
  ['size null', base({ rules: [{ tier: 'a', when: { size: null } }] })],
  ['limits 0', base({ limits: { max_parallel: 0 } })],
  ['limits 1', base({ limits: { max_parallel: 1 } })],
  ['limits 50', base({ limits: { max_parallel: 50 } })],
  ['limits 51', base({ limits: { max_parallel: 51 } })],
  ['limits 2.5', base({ limits: { max_parallel: 2.5 } })],
  ['limits NaN', base({ limits: { max_parallel: NaN } })],
  ['limits Infinity', base({ limits: { max_parallel: Infinity } })],
  ['limits 2**60', base({ limits: { max_parallel: 2 ** 60 } })],
  ['limits string', base({ limits: { max_parallel: '3' } })],
  ['limits missing field', base({ limits: {} })],
  ['prices ok', base({ prices: { sonnet: { input: 3, output: 15, cache_write: 3.75, cache_read: 0.3 }, 'claude-opus-4-1': { input: 0, output: 0 } } })],
  ['prices missing output', base({ prices: { sonnet: { input: 3 } } })],
  ['prices negative', base({ prices: { sonnet: { input: -1, output: 2 } } })],
  ['prices 10001', base({ prices: { sonnet: { input: 10001, output: 2, cache_read: 10001 } } })],
  ['prices 10000', base({ prices: { sonnet: { input: 10000, output: 10000 } } })],
  ['prices NaN', base({ prices: { sonnet: { input: NaN, output: 1 } } })],
  ['prices Infinity', base({ prices: { sonnet: { input: Infinity, output: 1 } } })],
  ['prices bad key', base({ prices: { 'Bad Key': { input: 1, output: 2 } } })],
  ['prices key too long', base({ prices: { ['a' + 'b'.repeat(61)]: { input: 1, output: 2 } } })],
  ['prices key __proto__', JSON.parse('{"version":1,"default":"a","tiers":{"a":{"model":"opus","effort":"low"}},"prices":{"__proto__":{"input":1,"output":2}}}')],
  ['prices null', base({ prices: null })],
  ['prices array', base({ prices: [] })],
  ['multi: many errors', { version: 3, default: 5, tiers: { A: { model: 1, effort: 2, x: 3 } }, rules: [{ tier: 1 }, 'x'], review: { after_tiers: 'a' }, limits: { max_parallel: 'a' }, prices: 1, extra: 1 }],
  ['multi: unknown tier in rules with refine errors', base({ rules: [{ tier: 'q', when: { paths_any: ['../x'] } }, { tier: 'a', when: {} }] })],
  ['refine runs despite other issues', { version: 1, default: 'nope', tiers: { a: { model: 'bad', effort: 'low' } } }],
  ['tiers value invalid + default unknown', { version: 1, default: 'b', tiers: { a: 5 } }],
  ['rules holey array', base({ rules: [, { tier: 'a', when: { text_any: ['x'] } }] })],
  ['unicode tier name', base({ tiers: { a: tier, 'é': tier } })],
  ['tier name newline suffix', base({ tiers: { a: tier, 'b\n': tier } })],
  ['bigint', base({ limits: { max_parallel: 3n } })],
  ['Map as tiers', base({ tiers: new Map() })],
  ['class instance as tier', base({ tiers: { a: new (class T { model = 'opus'; effort = 'low'; })() } })],
];

describe('policySchema parity with legacy full-zod schema', () => {
  it.each(cases)('%s', (_n, input) => {
    expect(norm(policySchema.safeParse(input) as never)).toEqual(norm(legacyPolicy.safeParse(input) as never));
  });

  it('glob problems are reported per item with the glob in the message', () => {
    const r = policySchema.safeParse(base({ rules: [{ tier: 'a', when: { paths_any: ['ok/*', 'a*b*c', '!neg', 'x/{y}'] } }] }));
    expect(r.error!.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['rules.0.when.paths_any.1', 'glob "a*b*c": segment "a*b*c" has more than one "*" (use "**" as a whole segment)'],
      ['rules.0.when.paths_any.2', 'glob "!neg": braces, extglobs and negation are not supported'],
      ['rules.0.when.paths_any.3', 'glob "x/{y}": braces, extglobs and negation are not supported'],
    ]);
  });

  it('each case actually exercises both pass and fail (sanity)', () => {
    const results = cases.map(([, i]) => legacyPolicy.safeParse(i).success);
    expect(results.some(Boolean)).toBe(true);
    expect(results.some((x) => !x)).toBe(true);
  });

  it('fuzz: random mutations of a valid policy behave identically', () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)]!;
    const junk: unknown[] = ['a*b*c', '{x}', null, undefined, 0, -1, 1.5, 51, 501, '', 'x', 'A', '../x', 'constructor', '__proto__', [], {}, [1], ['a'], true, NaN, 'a\nb', 'x'.repeat(201), { a: 1 }];
    const valid = () => ({
      version: 1,
      default: 'a',
      tiers: { a: { model: 'sonnet', effort: 'low', description: 'd' }, b: { model: 'opus', effort: 'high' } },
      rules: [{ tier: 'b', name: 'n', when: { text_any: ['x'], paths_any: ['a/**'], delta_any: ['added'], tag_any: ['t'], size: { min_tasks: 1, max_tasks: 2, min_deltas: 0, max_deltas: 3 } } }],
      review: { after_tiers: ['a'], reviewer: 'b' },
      limits: { max_parallel: 3 },
      prices: { sonnet: { input: 1, output: 2, cache_write: 3, cache_read: 4 } },
    });
    const paths = (o: unknown, p: (string | number)[] = []): (string | number)[][] =>
      o && typeof o === 'object' ? [p, ...Object.entries(o).flatMap(([k, v]) => paths(v, [...p, Array.isArray(o) ? Number(k) : k]))] : [p];
    let fails = 0;
    for (let n = 0; n < 3000; n++) {
      type Node = Record<string | number, unknown>;
      const doc = valid() as Node;
      const muts = 1 + Math.floor(rnd() * 3);
      for (let m = 0; m < muts; m++) {
        const ps = paths(doc).filter((p) => p.length);
        const p = pick(ps);
        let t = doc;
        for (const k of p.slice(0, -1)) t = t[k] as Node;
        const last = p[p.length - 1]!;
        if (rnd() < 0.2) delete t[last];
        else t[last] = pick(junk);
      }
      const a = norm(policySchema.safeParse(doc) as never);
      const b = norm(legacyPolicy.safeParse(doc) as never);
      if (!a.success) fails++;
      expect(a, JSON.stringify(doc)).toEqual(b);
    }
    expect(fails).toBeGreaterThan(500);
  });

  it('globProblem still agrees with the schema message', () => {
    const r = policySchema.safeParse(base({ rules: [{ tier: 'a', when: { paths_any: ['src/{a,b}'] } }] }));
    expect(r.success).toBe(false);
    expect(r.error!.issues[0]!.message).toBe(`glob "src/{a,b}": ${globProblem('src/{a,b}')}`);
    expect(globProblem('src/{a,b}')).toContain('braces');
    expect(r.error!.issues[0]!.path).toEqual(['rules', 0, 'when', 'paths_any', 0]);
  });
});

describe('decisions record parity', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const rec = (extra: Record<string, unknown> = {}) => ({ ts: '2026-01-01T00:00:00Z', by: 'me', kind: 'override', ...extra });
  const recs: [string, unknown][] = [
    ['minimal', rec()],
    ['full', rec({ taskKey: 'k', changeId: 'c', tier: 'heavy', model: 'opus', effort: 'high', source: 'user', reason: 'r', outcome: 'pass', note: 'n', runId: 'abcdef12' })],
    ['unknown key', rec({ extra: 1 })],
    ['bad kind', rec({ kind: 'nope' })],
    ['missing by', { ts: '2026-01-01T00:00:00Z', kind: 'run' }],
    ['ts 41', rec({ ts: longStr(41) })],
    ['ts 40', rec({ ts: longStr(40) })],
    ['ts offset form', rec({ ts: '2026-01-01T00:00:00+05:00' })],
    ['ts extended year', rec({ ts: '+275760-09-13T00:00:00.000Z' })],
    ['ts locale form', rec({ ts: 'December 25, 2026 EST' })],
    ['ts date only', rec({ ts: '2026-01-01' })],
    ['ts no millis', rec({ ts: '2026-01-01T00:00:00Z' })],
    ['ts millis', rec({ ts: '2026-01-01T00:00:00.123Z' })],
    ['by 101', rec({ by: longStr(101) })],
    ['taskKey 201', rec({ taskKey: longStr(201) })],
    ['changeId 201', rec({ changeId: longStr(201) })],
    ['tier bad', rec({ tier: 'Heavy' })],
    ['tier ok', rec({ tier: 'heavy-1' })],
    ['tier null', rec({ tier: null })],
    ['model 81', rec({ model: longStr(81) })],
    ['effort 21', rec({ effort: longStr(21) })],
    ['source 21', rec({ source: longStr(21) })],
    ['reason 501', rec({ reason: longStr(501) })],
    ['note 501', rec({ note: longStr(501) })],
    ['outcome bad', rec({ outcome: 'maybe' })],
    ['runId short', rec({ runId: 'abc' })],
    ['runId 33', rec({ runId: longStr(33).replace(/x/g, 'a') })],
    ['runId upper', rec({ runId: 'ABCDEFGH' })],
    ['runId 32', rec({ runId: 'a'.repeat(32) })],
    ['field undefined', rec({ taskKey: undefined })],
    ['field number', rec({ by: 5 })],
    ['array', []],
    ['string', 'x'],
    ['null', null],
    ['multi', { ts: 5, by: 6, kind: 7, extra: 1 }],
  ];

  it.each(recs)('readDecisions line: %s', async (_n, input) => {
    const root = mkdtempRealSync('ss-dec-');
    dirs.push(root);
    mkdirSync(path.join(root, '.specsquad'));
    writeFileSync(path.join(root, '.specsquad', 'decisions.jsonl'), JSON.stringify(input) + '\n');
    const st = await readDecisions(root);
    const legacy = legacyRecordSchema.safeParse(input);
    if (legacy.success) {
      expect(st.warnings).toEqual([]);
      expect(st.records).toEqual([JSON.parse(JSON.stringify(legacy.data))]);
    } else {
      expect(st.records).toEqual([]);
      expect(st.warnings).toEqual([{ file: '.specsquad/decisions.jsonl', line: 1, message: `ignored invalid record: ${legacy.error.issues[0]!.message}` }]);
    }
  });

  it.each(recs.filter(([n]) => !['array', 'string', 'null'].includes(n)))('appendDecision: %s', async (_n, input) => {
    const root = mkdtempRealSync('ss-dec-');
    dirs.push(root);
    const legacy = legacyRecordSchema.safeParse({ ...(input as object), ts: (input as { ts?: unknown }).ts ?? '2026-01-01T00:00:00.000Z' });
    if (legacy.success) {
      const out = await appendDecision(root, input as never);
      expect(JSON.parse(JSON.stringify(out))).toEqual(JSON.parse(JSON.stringify(legacy.data)));
    } else {
      await expect(appendDecision(root, input as never)).rejects.toThrow();
    }
  });

  it('appendDecision fills ts when omitted and does not write on invalid input', async () => {
    const root = mkdtempRealSync('ss-dec-');
    dirs.push(root);
    const ok = await appendDecision(root, { by: 'me', kind: 'run' });
    expect(ok.ts).toMatch(/^\d{4}-\d\d-\d\dT/);
    await expect(appendDecision(root, { by: 'me', kind: 'bogus' as never })).rejects.toThrow();
    const st = await readDecisions(root);
    expect(st.records).toHaveLength(1);
  });
});
