import { build } from 'esbuild';

const prod = process.argv.includes('--production');

// zod re-exports every locale (`export * as locales`); we only use the default English messages,
// so swap the locale barrel for English alone (~260 KB smaller minified).
const zodEnglishOnly = {
  name: 'zod-english-only',
  setup(b) {
    b.onResolve({ filter: /locales\/index\.js$/ }, (args) =>
      args.importer.includes('zod') ? { path: 'zod-locales', namespace: 'zod-en', pluginData: args.resolveDir } : undefined,
    );
    b.onLoad({ filter: /.*/, namespace: 'zod-en' }, (args) => ({
      contents: "export { default as en } from '../locales/en.js';",
      resolveDir: args.pluginData,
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
