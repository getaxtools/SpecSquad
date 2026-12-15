import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
// Resolves to core's dist, so build @specsquad/core before this runs. The root
// `npm run build` already does, and so does `npm run package -w specsquad-vscode`.
import { policyJsonSchema } from '@specsquad/core';

const prod = process.argv.includes('--production');
const here = path.dirname(fileURLToPath(import.meta.url));

// Generated on every build from the same zod schema that validates the policy
// at runtime, so the editor's completions cannot drift from what SpecSquad
// accepts. Absolute, so the file lands here whatever the current directory is.
await writeFile(path.join(here, 'media', 'routing.schema.json'), JSON.stringify(policyJsonSchema(), null, 2) + '\n');

// zod re-exports every locale (`export * as locales`); we only use the English messages,
// so swap any zod locale barrel for English alone (~260 KB smaller minified).
const zodEn = path.join(path.dirname(createRequire(import.meta.url).resolve('zod/package.json')), 'v4', 'locales', 'en.js');
const zodEnglishOnly = {
  name: 'zod-english-only',
  setup(b) {
    b.onResolve({ filter: /locales(\/index\.js)?$/ }, (args) =>
      args.path.includes('locales') && (args.importer.includes(`${path.sep}zod${path.sep}`) || args.path === 'zod/locales')
        ? { path: 'zod-locales', namespace: 'zod-en' }
        : undefined,
    );
    b.onLoad({ filter: /.*/, namespace: 'zod-en' }, () => ({
      contents: `export { default as en } from ${JSON.stringify(zodEn)};`,
      resolveDir: path.dirname(zodEn),
    }));
  },
};
await Promise.all([
  build({
    entryPoints: [path.join(here, 'src/extension.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    outfile: path.join(here, 'dist/extension.js'),
    external: ['vscode'],
    plugins: [zodEnglishOnly],
    sourcemap: !prod,
    minify: prod,
    logLevel: 'warning',
  }),
  build({
    entryPoints: [path.join(here, 'webview/board.ts')],
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    format: 'iife',
    outfile: path.join(here, 'media/board.js'),
    sourcemap: false,
    minify: prod,
    logLevel: 'warning',
  }),
]);
