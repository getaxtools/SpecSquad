import { z } from 'zod';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const MODEL_ALIASES = ['haiku', 'sonnet', 'opus', 'fable', 'inherit'] as const;
export const DELTA_KINDS = ['added', 'modified', 'removed', 'renamed'] as const;

/** Tier names end up in file names and agent names: keep them boring. */
export const TIER_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const MODEL_ID = /^claude-[a-z0-9][a-z0-9.-]{1,60}$/;

const tierName = z
  .string()
  .regex(TIER_NAME, 'tier names are lowercase letters, digits and dashes (max 32)')
  .refine((n) => !(n in Object.prototype), 'this tier name is reserved');
const shortStr = z.string().min(1).max(200);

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

const globStr = z
  .string()
  .min(1)
  .max(200)
  .superRefine((g, ctx) => {
    const p = globProblem(g);
    if (p) ctx.addIssue({ code: 'custom', message: `glob "${g}": ${p}` });
  });

export const modelSchema = z.union([
  z.enum(MODEL_ALIASES),
  z.string().regex(MODEL_ID, 'model must be an alias (haiku, sonnet, opus, fable, inherit) or a full id like claude-sonnet-5-5'),
]);

export const tierSchema = z.strictObject({
  model: modelSchema,
  effort: z.enum(EFFORTS),
  // Printable letters, marks, numbers, punctuation, symbols and plain spaces only:
  // no control, format (bidi) or line/paragraph separator characters.
  description: z
    .string()
    .max(300)
    .regex(/^[\p{L}\p{M}\p{N}\p{P}\p{S} ]*$/u, 'description must be one line of printable text')
    .optional(),
});

export const whenSchema = z
  .strictObject({
    text_any: z.array(shortStr).min(1).max(100).optional(),
    paths_any: z.array(globStr).min(1).max(100).optional(),
    delta_any: z.array(z.enum(DELTA_KINDS)).min(1).optional(),
    tag_any: z.array(shortStr).min(1).max(100).optional(),
    size: z
      .strictObject({
        min_tasks: z.number().int().min(0).optional(),
        max_tasks: z.number().int().min(0).optional(),
        min_deltas: z.number().int().min(0).optional(),
        max_deltas: z.number().int().min(0).optional(),
      })
      .optional(),
  })
  .refine((w) => Object.values(w).some((v) => v !== undefined), 'a rule needs at least one condition');

export const ruleSchema = z.strictObject({
  tier: tierName,
  when: whenSchema,
  name: z.string().max(80).optional(),
});

export const policySchema = z
  .strictObject({
    version: z.literal(1),
    default: tierName,
    tiers: z.record(tierName, tierSchema).refine((t) => Object.keys(t).length > 0, 'define at least one tier'),
    rules: z.array(ruleSchema).max(500).default([]),
    review: z
      .strictObject({
        after_tiers: z.array(tierName).min(1),
        reviewer: tierName,
      })
      .optional(),
    limits: z.strictObject({ max_parallel: z.number().int().min(1).max(50) }).optional(),
    // Optional USD per million tokens, keyed by model alias (haiku, sonnet, opus, fable) or full id.
    // SpecSquad ships no prices: fill in your own so `specsquad report` can show cost.
    prices: z
      .record(
        z.string().regex(/^[a-z0-9][a-z0-9.-]{0,60}$/, 'price keys are model aliases or ids'),
        z.strictObject({
          input: z.number().min(0).max(10_000),
          output: z.number().min(0).max(10_000),
          cache_write: z.number().min(0).max(10_000).optional(),
          cache_read: z.number().min(0).max(10_000).optional(),
        }),
      )
      .optional(),
  })
  .superRefine((p, ctx) => {
    const known = new Set(Object.keys(p.tiers));
    const check = (name: string, pathParts: (string | number)[]) => {
      if (!known.has(name)) ctx.addIssue({ code: 'custom', path: pathParts, message: `unknown tier "${name}"` });
    };
    check(p.default, ['default']);
    p.rules.forEach((r, i) => check(r.tier, ['rules', i, 'tier']));
    if (p.review) {
      p.review.after_tiers.forEach((t, i) => check(t, ['review', 'after_tiers', i]));
      check(p.review.reviewer, ['review', 'reviewer']);
    }
  });

export type Policy = z.infer<typeof policySchema>;
export type TierConfig = z.infer<typeof tierSchema>;
export type Rule = z.infer<typeof ruleSchema>;
export type Effort = (typeof EFFORTS)[number];
// x
