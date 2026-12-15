import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY_YAML, parsePolicy, policyJsonSchema, POLICY_SCHEMA_ID } from '../src/index.js';

const schema = policyJsonSchema();
const props = schema['properties'] as Record<string, Record<string, unknown>>;

/** Every place a description can hang, as `path -> text`. */
function descriptions(root: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (node: unknown, at: string) => {
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    if (at && typeof n['description'] === 'string') out[at] = n['description'];
    for (const [key, child] of Object.entries((n['properties'] as Record<string, unknown>) ?? {})) walk(child, `${at}.${key}`);
    if (n['additionalProperties'] && typeof n['additionalProperties'] === 'object') walk(n['additionalProperties'], `${at}.*`);
    if (n['items']) walk(n['items'], `${at}[]`);
    if (n['propertyNames']) walk(n['propertyNames'], `${at}{key}`);
    for (const [i, alt] of ((n['anyOf'] as unknown[]) ?? []).entries()) walk(alt, `${at}|${i}`);
  };
  walk(root, '');
  return out;
}

describe('policy JSON Schema', () => {
  it('describes the policy document', () => {
    expect(schema['$id']).toBe(POLICY_SCHEMA_ID);
    expect(schema['title']).toBe('SpecSquad routing policy');
    expect(schema['type']).toBe('object');
  });

  it('covers every top-level field the policy accepts', () => {
    expect(Object.keys(props).sort()).toEqual(['default', 'limits', 'prices', 'review', 'rules', 'tiers', 'version'].sort());
    expect(schema['required']).toEqual(expect.arrayContaining(['version', 'default', 'tiers']));
  });

  it('offers the model aliases and effort levels as completions', () => {
    const tier = (props['tiers']!['additionalProperties'] as Record<string, Record<string, Record<string, unknown>>>)['properties']!;
    const model = tier['model'] as Record<string, unknown>;
    expect((model['anyOf'] as Record<string, unknown>[])[0]!['enum']).toEqual(['haiku', 'sonnet', 'opus', 'fable', 'inherit']);
    expect(tier['effort']!['enum']).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  // Hover text is the point of the schema, and several fields share one schema
  // constant: registering a description on the shared object would give them
  // all the last one written. Pinning the exact text catches both a missing
  // description and one that belongs to another field.
  it('documents every field with its own text', () => {
    expect(descriptions(schema)).toEqual({
      '.version': 'Policy format version. Always 1.',
      '.default': 'Tier for any task that no rule matches.',
      '.tiers': 'Named tiers, each mapping to a model and an effort level.',
      '.tiers.*.model': 'Model for this tier: an alias (haiku, sonnet, opus, fable, inherit) or a full id like claude-sonnet-5-5.',
      '.tiers.*.effort': 'Effort level the agent runs at: low, medium, high, xhigh or max.',
      '.tiers.*.description': 'Optional note about when to use this tier. Shown on the board.',
      '.rules': 'Rules are checked in order and the first match wins. A task that matches none gets the default tier.',
      '.rules[].tier': 'Tier to use when this rule matches. Must be one of the tiers defined above.',
      '.rules[].when': 'Conditions for this rule. A rule needs at least one, and every condition given must hold.',
      '.rules[].when.text_any': 'Match when the task or change text contains any of these words.',
      '.rules[].when.paths_any':
        'Match when the change touches any of these paths. Globs allow "*" inside a segment and "**" as a whole segment.',
      '.rules[].when.delta_any': 'Match when the change has a spec delta of any of these kinds.',
      '.rules[].when.tag_any': 'Match when the change carries any of these tags.',
      '.rules[].when.size': 'Match on how big the change is.',
      '.rules[].when.size.min_tasks': 'Match only when the change has at least this many tasks.',
      '.rules[].when.size.max_tasks': 'Match only when the change has at most this many tasks.',
      '.rules[].when.size.min_deltas': 'Match only when the change has at least this many spec deltas.',
      '.rules[].when.size.max_deltas': 'Match only when the change has at most this many spec deltas.',
      '.rules[].name': 'Optional label shown as the reason a task got this tier.',
      '.review': 'Optional review pass after work at the named tiers.',
      '.review.after_tiers': 'Tiers whose tasks get a review pass.',
      '.review.reviewer': 'Tier the reviewer agent runs at.',
      '.limits': 'Optional limits on how SpecSquad dispatches work.',
      '.limits.max_parallel': 'Most tasks to run at once (1 to 50).',
      '.prices': 'Optional prices in USD per million tokens, keyed by model alias or id, so `specsquad report` can show cost.',
      '.prices.*.input': 'USD per million input tokens.',
      '.prices.*.output': 'USD per million output tokens.',
      '.prices.*.cache_write': 'Optional USD per million cache-write tokens.',
      '.prices.*.cache_read': 'Optional USD per million cache-read tokens.',
    });
  });

  it('keeps the tier-name pattern on every field that takes one', () => {
    const pattern = '^[a-z][a-z0-9-]{0,31}$';
    expect(props['default']!['pattern']).toBe(pattern);
    expect((props['tiers']!['propertyNames'] as Record<string, unknown>)['pattern']).toBe(pattern);
    const rule = (props['rules']!['items'] as Record<string, Record<string, Record<string, unknown>>>)['properties']!;
    expect(rule['tier']!['pattern']).toBe(pattern);
  });

  it('accepts the policy SpecSquad ships as its default', () => {
    // The schema and the runtime validator must agree about the default policy.
    const parsed = parsePolicy(DEFAULT_POLICY_YAML);
    expect(parsed.issues).toEqual([]);
    expect(parsed.policy).toBeDefined();
  });

  it('is plain JSON, so it can be written to a file as is', () => {
    expect(() => JSON.parse(JSON.stringify(schema))).not.toThrow();
  });
});
