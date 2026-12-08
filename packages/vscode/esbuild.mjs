import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';

const prod = process.argv.includes('--production');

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
    entryPoints: ['src/extension.ts'],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    plugins: [zodEnglishOnly],
    sourcemap: !prod,
    minify: prod,
    logLevel: 'warning',
  }),
  build({
    entryPoints: ['webview/board.ts'],
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    format: 'iife',
    outfile: 'media/board.js',
    sourcemap: false,
    minify: prod,
    logLevel: 'warning',
  }),
]);
