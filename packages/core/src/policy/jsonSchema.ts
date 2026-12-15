import * as z from 'zod/mini';
import { policySchema } from './schema.js';

/**
 * JSON Schema for `.specsquad/routing.yaml`, derived from the same zod schema
 * that validates the policy at runtime, so the two cannot drift.
 *
 * Editors use this for completion and hover docs; it is a help, not the
 * authority. Cross-field rules (a rule naming an unknown tier, for example)
 * live in `policySchema` as refinements, which JSON Schema cannot express:
 * `parsePolicy` stays the real check.
 */
/**
 * Identifier only: nothing fetches it, and the extension registers the schema
 * from a file inside the package. It names a path that exists, because some
 * YAML tooling tries to resolve `$id`.
 */
export const POLICY_SCHEMA_ID =
  'https://raw.githubusercontent.com/getaxtools/SpecSquad/main/packages/vscode/media/routing.schema.json';

/** Build the JSON Schema. `unrepresentable: 'any'` drops the cross-field refinements. */
export function policyJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(policySchema, {
    io: 'input',
    unrepresentable: 'any',
  }) as Record<string, unknown>;

  // zod emits its own $schema (draft 2020-12); keep it rather than claiming a
  // draft the output does not match.
  return {
    ...schema,
    $id: POLICY_SCHEMA_ID,
    title: 'SpecSquad routing policy',
    // An installed extension does not ship docs/, so point at the repo copy.
    description:
      'Tiers map to a model and effort level; rules decide which tier each task gets. Reference: https://github.com/getaxtools/SpecSquad/blob/main/docs/policy-reference.md',
  };
}
