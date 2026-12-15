import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { policyJsonSchema } from '@specsquad/core';
import manifest from '../package.json' with { type: 'json' };

const SCHEMA_PATH = fileURLToPath(new URL('../media/routing.schema.json', import.meta.url));

describe('routing.schema.json', () => {
  // The file is committed so a fresh clone and F5 have a schema before any
  // build, and so schema changes show up in review. esbuild rewrites it on
  // every build, so this test is what keeps the two honest.
  it('matches what the generator produces', () => {
    const onDisk = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
    expect(onDisk).toEqual(policyJsonSchema());
  });

  it('is registered for the policy file the extension reads', () => {
    const entries = manifest.contributes.yamlValidation;
    expect(entries).toContainEqual({
      fileMatch: '.specsquad/routing.yaml',
      url: './media/routing.schema.json',
    });
  });

  it('is packaged: media/** ships, and the file sits there', () => {
    const ignore = readFileSync(fileURLToPath(new URL('../.vscodeignore', import.meta.url)), 'utf8');
    expect(ignore).toMatch(/^!media\/\*\*$/m);
    expect(() => readFileSync(SCHEMA_PATH)).not.toThrow();
  });
});
