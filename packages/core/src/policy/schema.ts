import * as z from 'zod/mini';
import '../zod.js';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const MODEL_ALIASES = ['haiku', 'sonnet', 'opus', 'fable', 'inherit'] as const;
export const DELTA_KINDS = ['added', 'modified', 'removed', 'renamed'] as const;

/** Tier names end up in file names and agent names: keep them boring. */
export const TIER_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const MODEL_ID = /^claude-[a-z0-9][a-z0-9.-]{1,60}$/;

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
  model: modelSchema,
  effort: z.enum(EFFORTS),
  // Printable letters, marks, numbers, punctuation, symbols and plain spaces only:
  // no control, format (bidi) or line/paragraph separator characters.
  description: z.optional(
    z.string().check(z.maxLength(300), z.regex(/^[\p{L}\p{M}\p{N}\p{P}\p{S} ]*$/u, 'description must be one line of printable text')),
  ),
});

export const whenSchema = z
  .strictObject({
    text_any: list(shortStr, 100),
    paths_any: list(globStr, 100),
    delta_any: list(z.enum(DELTA_KINDS)),
    tag_any: list(shortStr, 100),
    size: z.optional(
      z.strictObject({
        min_tasks: count(),
        max_tasks: count(),
        min_deltas: count(),
        max_deltas: count(),
      }),
    ),
  })
  .check(z.refine((w) => Object.values(w).some((v) => v !== undefined), 'a rule needs at least one condition'));

export const ruleSchema = z.strictObject({
  tier: tierName,
  when: whenSchema,
  name: z.optional(z.string().check(z.maxLength(80))),
});

export const policySchema = z
  .strictObject({
    version: z.literal(1),
    default: tierName,
    tiers: z.record(tierName, tierSchema).check(z.refine((t) => Object.keys(t).length > 0, 'define at least one tier')),
    rules: z._default(z.array(ruleSchema).check(z.maxLength(500)), []),
    review: z.optional(
      z.strictObject({
        after_tiers: z.array(tierName).check(z.minLength(1)),
        reviewer: tierName,
      }),
    ),
    limits: z.optional(z.strictObject({ max_parallel: z.int().check(z.gte(1), z.lte(50)) })),
    // Optional USD per million tokens, keyed by model alias (haiku, sonnet, opus, fable) or full id.
    // SpecSquad ships no prices: fill in your own so `specsquad report` can show cost.
    prices: z.optional(
      z.record(
        z.string().check(z.regex(/^[a-z0-9][a-z0-9.-]{0,60}$/, 'price keys are model aliases or ids')),
        z.strictObject({
          input: price(),
          output: price(),
          cache_write: z.optional(price()),
          cache_read: z.optional(price()),
        }),
      ),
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
