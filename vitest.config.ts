import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@specsquad/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
      '@test/tmp': fileURLToPath(new URL('./test/helpers/tmp.ts', import.meta.url)),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    // CLI end-to-end tests spawn node many times; allow for a busy machine.
    testTimeout: 30_000,
  },
});
