import { describe, expect, it } from 'vitest';
import { link, mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Router, assertRealRoot, assertSafeRoot, checkTarget, parsePolicy, parseTasks, safeAppendFile, safeWriteFile, DEFAULT_POLICY_YAML, UnsafePathError } from '@specsquad/core';

const policy = parsePolicy(DEFAULT_POLICY_YAML).policy!;
const change = { id: 'c', dir: 'c', archived: false, hasProposal: true, hasDesign: false, tags: [], designPaths: [], deltas: [], tasks: [] };

describe('security regressions (Phase 1 review)', () => {
  it('ignores inherited Object properties as tier names', () => {
    const router = new Router(policy);
    for (const name of ['constructor', 'tostring', 'hasownproperty']) {
      const [task] = parseTasks('c', `- [ ] 1.1 do thing [tier:${name}]`);
      const r = router.route(task!, change, name);
      expect(r.tier, name).toBe('standard');
      expect(r.model).toBe('sonnet');
    }
  });

  it('rejects globs that backtrack badly, braces and extglobs', () => {
    for (const g of ['*a*a*a*ab', 'src/{a,b}/**', '!(x)/**', 'src/**/*.+(ts|js)']) {
      const r = parsePolicy(`version: 1\ndefault: a\ntiers:\n  a: { model: haiku, effort: low }\nrules:\n  - tier: a\n    when: { paths_any: ["${g}"] }\n`);
      expect(r.policy, g).toBeUndefined();
    }
    const ok = parsePolicy(`version: 1\ndefault: a\ntiers:\n  a: { model: haiku, effort: low }\nrules:\n  - tier: a\n    when: { paths_any: ["src/**/*.ts", "db/migrations/**"] }\n`);
    expect(ok.policy).toBeDefined();
  });

  it('rejects descriptions with line/paragraph separators, NEL, controls and bidi characters', () => {
    for (const ch of ['\u2028', '\u2029', '\u0085', '\u0007', '\u202E']) {
      const yaml = `version: 1\ndefault: a\ntiers:\n  a: { model: haiku, effort: low, description: ${JSON.stringify('x' + ch + 'tools: Bash')} }\n`;
      expect(parsePolicy(yaml).policy, JSON.stringify(ch)).toBeUndefined();
    }
  });

  it('rejects Windows streams, reserved names and trailing dots', () => {
    const root = path.resolve('/repo');
    for (const bad of ['.specsquad/x:stream', '.specsquad/a. ', '.specsquad/a.', '.specsquad/NUL', '.specsquad/com1.txt', '.specsquad/a<b']) {
      expect(() => checkTarget(root, bad), bad).toThrow(UnsafePathError);
    }
  });

  it('append replaces the file instead of writing through a hard link, and fixes a missing newline', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'specsquad-sec-'));
    try {
      await mkdir(path.join(dir, '.specsquad'));
      const outside = path.join(dir, 'outside.txt');
      await writeFile(outside, 'original');
      const target = path.join(dir, '.specsquad', 'decisions.jsonl');
      try {
        await link(outside, target);
      } catch {
        return; // hard links not permitted here
      }
      await safeAppendFile(dir, '.specsquad/decisions.jsonl', '{"a":1}\n');
      expect(await readFile(outside, 'utf8')).toBe('original');
      expect(await readFile(target, 'utf8')).toBe('original\n{"a":1}\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('security regressions (Phase 2 review)', async () => {
  const { classifyPath } = await import('@specsquad/core');
  it('classifyPath never yields a change with an empty folder name', () => {
    for (const p of ['openspec/changes/', 'openspec/changes/archive/', 'openspec/changes//tasks.md', 'openspec\\changes\\\\x']) {
      const r = classifyPath(p);
      if (r.kind === 'change') expect(r.dir.split('/').pop(), p).not.toBe('');
    }
    expect(classifyPath('openspec/changes/').kind).toBe('all');
    expect(classifyPath('openspec/changes//add-auth/tasks.md')).toEqual({ kind: 'change', dir: 'openspec/changes/add-auth', archived: false });
  });
});

/**
 * The root used to come from a folder already open in the editor, so only the
 * path *below* it was checked. Once the root is chosen (a setting, a folder
 * picker) it is an input too. Both cases below were reproduced against the real
 * code before the guard existed: the junction wrote outside the chosen folder
 * with no error, and every odd shape resolved straight through.
 */
describe('chosen plan root', () => {
  const win = process.platform === 'win32';

  it('rejects shapes that would land a write somewhere other than it says', () => {
    const bad = win
      ? ['\\\\?\\C:\\repo', '\\\\.\\pipe\\x', '\\\\server\\share\\plans', 'C:\\', 'C:', 'C:\\repo.', 'C:\\repo ', 'C:\\a\\nul\\b', 'relative\\path', '', '   ']
      : ['//?/C:/repo', '//./pipe/x', '//server/share/plans', '/', 'relative/path', '', '   '];
    for (const root of bad) {
      expect(() => assertSafeRoot(root), JSON.stringify(root)).toThrow(UnsafePathError);
    }
  });

  it('accepts an ordinary folder and returns it resolved', () => {
    const ok = win ? 'C:\\code\\plans' : '/home/me/plans';
    expect(assertSafeRoot(ok)).toBe(path.resolve(ok));
  });

  it('accepts a real folder and reports a missing one', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ss-root-'));
    try {
      expect(await assertRealRoot(dir)).toBe(path.resolve(dir));
      await expect(assertRealRoot(path.join(dir, 'nope'))).rejects.toThrow(UnsafePathError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // isSymbolicLink() is true for a Windows junction, which is what makes the
  // final-component check enough to stop the redirect.
  it('names the link when the chosen folder is one', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'ss-root-'));
    try {
      const real = path.join(base, 'real');
      const linked = path.join(base, 'linked');
      await mkdir(real, { recursive: true });
      try {
        await symlink(real, linked, 'junction');
      } catch {
        return; // links not permitted on this machine
      }
      await expect(assertRealRoot(linked)).rejects.toThrow(/linked folder/);
      await expect(safeWriteFile(linked, '.specsquad/p.txt', 'x')).rejects.toThrow(/linked folder/);
      await expect(stat(path.join(real, '.specsquad', 'p.txt'))).rejects.toThrow();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  // Windows ships ten junctions in every user profile, macOS has /tmp and Linux
  // has bind mounts: refusing a linked ancestor would reject ordinary folders
  // for something the OS did, so only the chosen folder itself is checked.
  it('accepts an ordinary folder reached through a linked parent', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'ss-root-'));
    try {
      const real = path.join(base, 'real');
      const linkdir = path.join(base, 'linkdir');
      await mkdir(path.join(real, 'sub'), { recursive: true });
      try {
        await symlink(real, linkdir, 'junction');
      } catch {
        return; // links not permitted on this machine
      }
      const resolved = await assertRealRoot(path.join(linkdir, 'sub'));
      expect(resolved).toBe(await realpath(path.join(real, 'sub')));
      await safeWriteFile(path.join(linkdir, 'sub'), '.specsquad/p.txt', 'ok');
      expect(await readFile(path.join(real, 'sub', '.specsquad', 'p.txt'), 'utf8')).toBe('ok');
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  // \plans and /plans are absolute to path.isAbsolute but name no drive, so
  // they land on whichever drive the process is on.
  // One case per guard, asserting the message, so that removing any single
  // check is visible here: on Windows the drive check fires first for several
  // of these shapes and would otherwise mask the guard being tested.
  it('says which rule a bad root broke', () => {
    const win = process.platform === 'win32';
    const cases: Array<[string, RegExp]> = win
      ? [
          ['\\\\?\\C:\\repo', /extended-length and device/],
          ['\\\\.\\pipe\\x', /extended-length and device/],
          ['\\\\server\\share\\plans', /network \(UNC\)/],
          ['C:\\', /filesystem root/],
          ['C:\\repo.', /unsafe folder name/],
          ['C:\\a\\nul\\b', /unsafe folder name/],
          ['plans', /absolute path/],
          ['\\plans', /must name a drive/],
        ]
      : [
          ['//?/C:/repo', /extended-length and device/],
          ['//./pipe/x', /extended-length and device/],
          ['//server/share/plans', /network \(UNC\)/],
          ['/', /filesystem root/],
          ['/a/nul/b', /unsafe folder name/],
          ['plans', /absolute path/],
        ];
    for (const [root, message] of cases) {
      expect(() => assertSafeRoot(root), JSON.stringify(root)).toThrow(message);
    }
  });

  it('rejects a Windows root that names no drive', () => {
    if (process.platform !== 'win32') return;
    for (const root of ['\\plans', '/plans', '\\code\\plans']) {
      expect(() => assertSafeRoot(root), JSON.stringify(root)).toThrow(/must name a drive/);
    }
  });

  it('refuses a file used as a root', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ss-root-'));
    try {
      const f = path.join(dir, 'notadir');
      await writeFile(f, 'x');
      await expect(assertRealRoot(f)).rejects.toThrow(UnsafePathError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
