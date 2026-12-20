// Copy of the decisions record schema as it was at HEAD (full `zod`), kept only so the parity
// test can compare it with the current zod/mini implementation.
import { z } from 'zod';
import { TIER_NAME } from './schema.js';

export const legacyRecordSchema = z.strictObject({
  ts: z.string().max(40).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/),
  by: z.string().max(100),
  kind: z.enum(['override', 'clear', 'run', 'review', 'completed']),
  taskKey: z.string().max(200).optional(),
  changeId: z.string().max(200).optional(),
  tier: z.string().regex(TIER_NAME).optional(),
  model: z.string().max(80).optional(),
  effort: z.string().max(20).optional(),
  source: z.string().max(20).optional(),
  reason: z.string().max(500).optional(),
  outcome: z.enum(['pass', 'fail']).optional(),
  note: z.string().max(500).optional(),
  runId: z.string().regex(/^[a-z0-9]{8,32}$/).optional(),
});
