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

/**
 * How much of `openspec/specs/` SpecSquad will read.
 *
 * `changes/` is bounded by how people work: a repo has as many open changes as
 * it has work in flight. `specs/` is not — it is advertised as everything the
 * system does, so it only grows, and it is the one tree a committed directory
 * bomb could make the biggest in the repo. Each limit truncates with a warning
 * that names what was dropped; none of them throws, and none shows a short list
 * as though it were complete.
 */
export const MAX_CAPABILITIES = 500;

/** Requirements read from one capability's spec.md. */
export const MAX_REQUIREMENTS_PER_CAPABILITY = 500;
