/**
 * How much of a repo file SpecSquad will read.
 *
 * Every file SpecSquad reads is one a person or another tool can commit, so
 * each read is bounded: a 2 GB `decisions.jsonl` must fail as "too big", not as
 * an out-of-memory crash. The limit is deliberately generous — a plan that
 * reaches it is a mistake, not a big project — and it is shared so the OpenSpec
 * files, the policy and the decisions log cannot drift apart.
 *
 * `specsquad watch` re-reads the policy and the decisions log on every flush,
 * which is why their cost matters as much as the one-shot commands'.
 */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** The warning text used wherever a file is skipped for being too big. */
export function tooBigMessage(size: number): string {
  return `skipped: ${size} bytes is larger than the ${MAX_FILE_BYTES} byte limit`;
}
