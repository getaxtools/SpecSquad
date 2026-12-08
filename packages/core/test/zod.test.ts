import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { policySchema } from '../src/policy/schema.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tsFiles(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : [],
  );
}

describe('zod in core', () => {
  // Full zod bundles runtime code generation (new Function) and validators for JWTs, cards and
  // IBANs into the extension; Marketplace scanning flags them. Core must use zod/mini only.
  it('core imports zod/mini only, and never re-exports the namespace', () => {
    for (const f of tsFiles(SRC)) {
      const src = readFileSync(f, 'utf8');
      const rel = path.relative(SRC, f);
      expect(src, rel).not.toMatch(/from ['"]zod(\/v4)?(\/classic)?['"]/);
      expect(src, rel).not.toMatch(/from ['"]zod\/v[34]\/(classic|core)/);
      expect(src, rel).not.toMatch(/export\s*\{[^}]*\bz\b[^}]*\}/);
      expect(src, rel).not.toMatch(/export \* as z\b/);
    }
  });

  it('policy errors keep readable English messages', () => {
    const r = policySchema.safeParse({ version: 1, default: 'a', tiers: { a: { model: 'opus', effort: 'nope' } }, limits: { max_parallel: 'x' } });
    expect(r.success).toBe(false);
    const msgs = r.error!.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    expect(msgs).toContain('tiers.a.effort: Invalid option: expected one of "low"|"medium"|"high"|"xhigh"|"max"');
    expect(msgs).toContain('limits.max_parallel: Invalid input: expected number, received string');
  });
});
