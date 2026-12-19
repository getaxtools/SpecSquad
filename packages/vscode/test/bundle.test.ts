/**
 * Checks the built extension bundle (run `npm run build` or `npm run package -w specsquad-vscode`
 * first; skipped when dist/extension.js does not exist). The Marketplace scanner flags zod's
 * `new Function` code generation, so the bundle must not contain it, and zod's English messages
 * must still be registered at runtime.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const BUNDLE = fileURLToPath(new URL('../dist/extension.js', import.meta.url));
const RUNNER = fileURLToPath(new URL('./fixtures/run-bundle.cjs', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));

describe.skipIf(!existsSync(BUNDLE))('built extension bundle', () => {
  it('has no Function constructor or eval', () => {
    const src = readFileSync(BUNDLE, 'utf8');
    expect(src).not.toMatch(/\bFunction\b/);
    expect(src).not.toMatch(/\beval\s*\(/);
  });

  it('does not read the home folder, the OS user or Claude Code config paths, and the reviewer has no Bash', () => {
    // core's findTranscriptsDir (CLI only) does read the home folder; it must stay out of the extension.
    const src = readFileSync(BUNDLE, 'utf8');
    expect(src).not.toMatch(/require\(["'](node:)?os["']\)/);
    expect(src).not.toMatch(/homedir|userInfo|CLAUDE_CONFIG_DIR/);
    expect(src).not.toMatch(/\.claude[\\/]+projects/);
    expect(src).not.toMatch(/Read, Grep, Glob, Bash/);
  });

  it('makes no network call and starts no process', () => {
    // The two rules this project states plainly ("No network calls", "child
    // processes with argument arrays only" — and the extension starts none at
    // all). Asserted on the bundle rather than the sources, so a dependency
    // cannot bring either in: a release audit found the bundle clean by hand,
    // and this keeps it that way.
    const src = readFileSync(BUNDLE, 'utf8');
    expect(src).not.toMatch(/require\(["'](node:)?child_process["']\)/);
    expect(src).not.toMatch(/require\(["'](node:)?(net|http|https|tls|dgram|dns)["']\)/);
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).not.toMatch(/XMLHttpRequest|WebSocket|EventSource/);
    expect(src).not.toMatch(/\bexecFile\b|\bspawnSync\b|\bexecSync\b/);
  });

  it('writes the clipboard but never reads it', () => {
    // Copy Next Task and Copy Command write; nothing should read what the user
    // last copied, which could be anything.
    const src = readFileSync(BUNDLE, 'utf8');
    expect(src).toMatch(/clipboard\.writeText/);
    expect(src).not.toMatch(/clipboard\.readText/);
  });

  it('keeps zod error messages in English at runtime (config(en()) survives bundling)', async () => {
    const d = await mkdtemp(path.join(tmpdir(), 'specsquad-bundle-'));
    try {
      await cp(FIXTURE, d, { recursive: true });
      await mkdir(path.join(d, '.specsquad'), { recursive: true });
      await writeFile(path.join(d, '.specsquad', 'routing.yaml'), 'version: 1\ndefault: a\ntiers:\n  a: {model: opus, effort: nope}\nlimits: {max_parallel: 99}\nextra: 1\n');
      const r = spawnSync(process.execPath, [RUNNER, d, BUNDLE], { encoding: 'utf8' });
      expect(r.stderr).toBe('');
      expect(r.stdout).toContain('line 4: tiers.a.effort: Invalid option: expected one of "low"|"medium"|"high"|"xhigh"|"max"');
      expect(r.stdout).toContain('limits.max_parallel: Too big: expected number to be <=50');
      expect(r.stdout).toContain('Unrecognized key: "extra"');
      expect(r.stdout).not.toMatch(/Invalid input$/m);
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });
});
