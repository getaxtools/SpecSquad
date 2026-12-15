import * as z from 'zod/mini';
import '../zod.js';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const MODEL_ALIASES = ['haiku', 'sonnet', 'opus', 'fable', 'inherit'] as const;
export const DELTA_KINDS = ['added', 'modified', 'removed', 'renamed'] as const;

/** Tier names end up in file names and agent names: keep them boring. */
export const TIER_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const MODEL_ID = /^claude-[a-z0-9][a-z0-9.-]{1,60}$/;

/**
 * Attach a one-line description, which editors show as hover text through the
 * generated JSON Schema. Clones first: several fields share one schema
 * constant, and registering on the shared instance would give them all the
 * last description written.
 */
const doc = <T extends z.ZodMiniType>(schema: T, description: string): T => {
  const copy = z.clone(schema);
  z.globalRegistry.add(copy, { description });
  return copy as T;
};

const tierName = z.string().check(
  z.regex(TIER_NAME, 'tier names are lowercase letters, digits and dashes (max 32)'),
  z.refine((n) => !(n in Object.prototype), 'this tier name is reserved'),
);
const shortStr = z.string().check(z.minLength(1), z.maxLength(200));
const list = <T extends z.ZodMiniType>(item: T, max?: number) =>
  z.optional(z.array(item).check(z.minLength(1), ...(max === undefined ? [] : [z.maxLength(max)])));
const count = () => z.optional(z.int().check(z.gte(0)));
const price = () => z.number().check(z.gte(0), z.lte(10_000));

/**
 * Globs are matched against paths from user-written markdown, so keep them
 * linear-time: each segment is "**" or has at most one "*"; no braces,
 * extglobs, or negation.
 */
export function globProblem(glob: string): string | null {
  if (/[{}()!+@|]/.test(glob)) return 'braces, extglobs and negation are not supported';
  for (const seg of glob.split('/')) {
    if (seg === '**') continue;
    if ((seg.match(/\*/g)?.length ?? 0) > 1) return `segment "${seg}" has more than one "*" (use "**" as a whole segment)`;
  }
  return null;
}

const globStr = z.string().check(
  z.minLength(1),
  z.maxLength(200),
  z.superRefine((g, ctx) => {
    const p = globProblem(g);
    if (p) ctx.addIssue({ code: 'custom', message: `glob "${g}": ${p}`, input: g });
  }),
);

export const modelSchema = z.union([
  z.enum(MODEL_ALIASES),
  z.string().check(z.regex(MODEL_ID, 'model must be an alias (haiku, sonnet, opus, fable, inherit) or a full id like claude-sonnet-5-5')),
]);

export const tierSchema = z.strictObject({
  model: doc(modelSchema, 'Model for this tier: an alias (haiku, sonnet, opus, fable, inherit) or a full id like claude-sonnet-5-5.'),
  effort: doc(z.enum(EFFORTS), 'Effort level the agent runs at: low, medium, high, xhigh or max.'),
  // Printable letters, marks, numbers, punctuation, symbols and plain spaces only:
  // no control, format (bidi) or line/paragraph separator characters.
  description: doc(
    z.optional(
      z.string().check(z.maxLength(300), z.regex(/^[\p{L}\p{M}\p{N}\p{P}\p{S} ]*$/u, 'description must be one line of printable text')),
    ),
    'Optional note about when to use this tier. Shown on the board.',
  ),
});

export const whenSchema = z
  .strictObject({
    text_any: doc(list(shortStr, 100), 'Match when the task or change text contains any of these words.'),
    paths_any: doc(list(globStr, 100), 'Match when the change touches any of these paths. Globs allow "*" inside a segment and "**" as a whole segment.'),
    delta_any: doc(list(z.enum(DELTA_KINDS)), 'Match when the change has a spec delta of any of these kinds.'),
    tag_any: doc(list(shortStr, 100), 'Match when the change carries any of these tags.'),
    size: doc(
      z.optional(
        z.strictObject({
          min_tasks: doc(count(), 'Match only when the change has at least this many tasks.'),
          max_tasks: doc(count(), 'Match only when the change has at most this many tasks.'),
          min_deltas: doc(count(), 'Match only when the change has at least this many spec deltas.'),
          max_deltas: doc(count(), 'Match only when the change has at most this many spec deltas.'),
        }),
      ),
      'Match on how big the change is.',
    ),
  })
  .check(z.refine((w) => Object.values(w).some((v) => v !== undefined), 'a rule needs at least one condition'));

export const ruleSchema = z.strictObject({
  tier: doc(tierName, 'Tier to use when this rule matches. Must be one of the tiers defined above.'),
  when: doc(whenSchema, 'Conditions for this rule. A rule needs at least one, and every condition given must hold.'),
  name: doc(z.optional(z.string().check(z.maxLength(80))), 'Optional label shown as the reason a task got this tier.'),
});

export const policySchema = z
  .strictObject({
    version: doc(z.literal(1), 'Policy format version. Always 1.'),
    default: doc(tierName, 'Tier for any task that no rule matches.'),
    tiers: doc(
      z.record(tierName, tierSchema).check(z.refine((t) => Object.keys(t).length > 0, 'define at least one tier')),
      'Named tiers, each mapping to a model and an effort level.',
    ),
    rules: doc(
      z._default(z.array(ruleSchema).check(z.maxLength(500)), []),
      'Rules are checked in order and the first match wins. A task that matches none gets the default tier.',
    ),
    review: doc(
      z.optional(
        z.strictObject({
          after_tiers: doc(z.array(tierName).check(z.minLength(1)), 'Tiers whose tasks get a review pass.'),
          reviewer: doc(tierName, 'Tier the reviewer agent runs at.'),
        }),
      ),
      'Optional review pass after work at the named tiers.',
    ),
    limits: doc(
      z.optional(z.strictObject({ max_parallel: doc(z.int().check(z.gte(1), z.lte(50)), 'Most tasks to run at once (1 to 50).') })),
      'Optional limits on how SpecSquad dispatches work.',
    ),
    // Optional USD per million tokens, keyed by model alias (haiku, sonnet, opus, fable) or full id.
    // SpecSquad ships no prices: fill in your own so `specsquad report` can show cost.
    prices: doc(
      z.optional(
        z.record(
          z.string().check(z.regex(/^[a-z0-9][a-z0-9.-]{0,60}$/, 'price keys are model aliases or ids')),
          z.strictObject({
            input: doc(price(), 'USD per million input tokens.'),
            output: doc(price(), 'USD per million output tokens.'),
            cache_write: doc(z.optional(price()), 'Optional USD per million cache-write tokens.'),
            cache_read: doc(z.optional(price()), 'Optional USD per million cache-read tokens.'),
          }),
        ),
      ),
      'Optional prices in USD per million tokens, keyed by model alias or id, so `specsquad report` can show cost.',
    ),
  })
  .check(
    z.superRefine((p, ctx) => {
      const known = new Set(Object.keys(p.tiers));
      const check = (name: string, pathParts: (string | number)[]) => {
        if (!known.has(name)) ctx.addIssue({ code: 'custom', path: pathParts, message: `unknown tier "${name}"`, input: name });
      };
      check(p.default, ['default']);
      p.rules.forEach((r, i) => check(r.tier, ['rules', i, 'tier']));
      if (p.review) {
        p.review.after_tiers.forEach((t, i) => check(t, ['review', 'after_tiers', i]));
        check(p.review.reviewer, ['review', 'reviewer']);
      }
    }),
  );

export type Policy = z.infer<typeof policySchema>;
export type TierConfig = z.infer<typeof tierSchema>;
export type Rule = z.infer<typeof ruleSchema>;
export type Effort = (typeof EFFORTS)[number];
