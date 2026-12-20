/**
 * The merged-specs parser: `openspec/specs/<capability>/spec.md`.
 *
 * Rule numbers refer to `openspec/changes/finished-work/design.md`, which
 * records this change's design-stage threat model.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isCapabilityName, loadRepo, loadSpecs, parseRequirements, type ParseWarning } from '@specsquad/core';
import { MAX_CAPABILITIES, MAX_REQUIREMENTS_PER_CAPABILITY } from '@specsquad/core';
import { mkdtempReal } from '@test/tmp';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function repo(): Promise<string> {
  const d = await mkdtempReal('specsquad-specs-');
  dirs.push(d);
  await mkdir(path.join(d, 'openspec/changes'), { recursive: true });
  return d;
}
async function cap(root: string, name: string, src: string) {
  const dir = path.join(root, 'openspec/specs', name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'spec.md'), src);
}

const SPEC = `# auth

## Requirements

### Requirement: Users sign in with a password
The system SHALL accept a password.

### Requirement: Sessions expire
The system SHALL end a session after an hour.
`;

describe('parseRequirements', () => {
  it('reads each requirement and the line it is written on', () => {
    const { requirements, truncated } = parseRequirements(SPEC);
    expect(requirements).toEqual([
      { text: 'Users sign in with a password', line: 5 },
      { text: 'Sessions expire', line: 8 },
    ]);
    expect(truncated).toBe(0);
  });

  it('is indifferent to case and to extra spacing', () => {
    const { requirements } = parseRequirements('###   requirement:   Spaced out   \n');
    expect(requirements).toEqual([{ text: 'Spaced out', line: 1 }]);
  });

  it('keeps a heading that names nothing, rather than dropping it silently', () => {
    expect(parseRequirements('### Requirement:\n').requirements).toEqual([{ text: '', line: 1 }]);
  });

  it('ignores headings that are not requirements', () => {
    const { requirements } = parseRequirements('## Requirements\n### Scenario: x\n#### Requirement: too deep\n### Requirement: yes\n');
    expect(requirements).toEqual([{ text: 'yes', line: 4 }]);
  });

  it('counts every line ending the same way', () => {
    for (const nl of ['\n', '\r\n', '\r']) {
      const src = ['# t', '', '### Requirement: One', '', '### Requirement: Two'].join(nl);
      expect(parseRequirements(src).requirements.map((r) => r.line)).toEqual([3, 5]);
    }
  });

  it('caps requirements and says how many it dropped (R4)', () => {
    const src = Array.from({ length: MAX_REQUIREMENTS_PER_CAPABILITY + 7 }, (_, i) => `### Requirement: R${i}`).join('\n');
    const { requirements, truncated } = parseRequirements(src);
    expect(requirements).toHaveLength(MAX_REQUIREMENTS_PER_CAPABILITY);
    expect(truncated).toBe(7);
  });

  it('parses a 2 MB single-line spec.md in well under a second (R5)', () => {
    // The shape that stalled the task parser was three adjacent quantifiers:
    // `/^###\s+Requirement:\s*(.*?)\s*$/`. This must stay linear.
    const long = `### Requirement:${' '.repeat(2 * 1024 * 1024)}`;
    const hashes = '#'.repeat(2 * 1024 * 1024);
    const start = Date.now();
    expect(parseRequirements(long).requirements).toHaveLength(1);
    expect(parseRequirements(hashes).requirements).toEqual([]);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe('isCapabilityName (R2)', () => {
  it('accepts an ordinary capability folder', () => {
    for (const n of ['auth', 'user-profile', 'billing_v2', 'Auth', '__proto__', 'a']) {
      expect(isCapabilityName(n), n).toBe(true);
    }
  });

  it('refuses anything that is not one path segment', () => {
    for (const n of ['', '.', '..', 'a/b', 'a\\b', 'C:', 'C:/x', 'a\0b', '../escape']) {
      expect(isCapabilityName(n), JSON.stringify(n)).toBe(false);
    }
  });

  it('stays linear on a long name, despite the two adjacent quantifiers (R5)', () => {
    // RESERVED ends `[ \t]*(\..*)?$`, which is the shape R5 forbids in general.
    // Measured rather than argued, and a directory name is 255 bytes anyway.
    const start = Date.now();
    for (const n of [1e4, 1e5, 1e6]) expect(isCapabilityName(`con${' '.repeat(n)}x`)).toBe(true);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('refuses a Windows reserved device name, with or without an extension', () => {
    for (const n of ['CON', 'con', 'PRN', 'aux', 'NUL', 'COM1', 'lpt9', 'NUL.md', 'con.txt']) {
      expect(isCapabilityName(n), n).toBe(false);
    }
    // These only look like device names.
    for (const n of ['console', 'com0', 'lpt10', 'nuller']) {
      expect(isCapabilityName(n), n).toBe(true);
    }
  });
});

/** A reader over a plain map, so the walk can be tested without a filesystem. */
function fakeReader(tree: Record<string, string>, names: string[]) {
  return {
    listDirs: async () => names,
    readIfExists: async (file: string) => {
      const key = file.replace(/\\/g, '/');
      return Object.keys(tree).find((k) => key.endsWith(k)) ? tree[Object.keys(tree).find((k) => key.endsWith(k))!] : undefined;
    },
  };
}

describe('loadSpecs', () => {
  it('reads each capability and its requirements', async () => {
    const r = await loadSpecs('/root', fakeReader({ 'specs/auth/spec.md': SPEC }, ['auth']));
    expect(r.capabilities).toHaveLength(1);
    expect(r.capabilities[0]).toMatchObject({ name: 'auth', label: 'auth', file: 'openspec/specs/auth/spec.md', truncated: 0 });
    expect(r.capabilities[0]!.requirements.map((q) => q.text)).toEqual(['Users sign in with a password', 'Sessions expire']);
  });

  it('skips a capability folder with no spec.md, without a warning', async () => {
    const r = await loadSpecs('/root', fakeReader({}, ['empty']));
    expect(r.capabilities).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('skips a name that is not one path segment, and says which (R2)', async () => {
    const r = await loadSpecs('/root', fakeReader({ 'specs/auth/spec.md': SPEC }, ['..', 'a/b', 'CON', 'auth']));
    expect(r.capabilities.map((c) => c.name)).toEqual(['auth']);
    expect(r.warnings.filter((w) => w.message.includes('single path segment'))).toHaveLength(3);
  });

  it('caps capabilities and says how many it dropped (R4)', async () => {
    const names = Array.from({ length: MAX_CAPABILITIES + 3 }, (_, i) => `c${String(i).padStart(4, '0')}`);
    const tree = Object.fromEntries(names.map((n) => [`specs/${n}/spec.md`, '### Requirement: x']));
    const r = await loadSpecs('/root', fakeReader(tree, names));
    expect(r.capabilities).toHaveLength(MAX_CAPABILITIES);
    expect(r.truncated).toBe(3);
    expect(r.warnings.some((w) => w.message.includes(`${MAX_CAPABILITIES} capabilities`))).toBe(true);
  });

  it('a capability named __proto__ is ordinary and pollutes nothing (R9)', async () => {
    const names = ['__proto__', 'constructor', 'prototype'];
    const tree = Object.fromEntries(names.map((n) => [`specs/${n}/spec.md`, '### Requirement: x']));
    const r = await loadSpecs('/root', fakeReader(tree, names));
    expect(r.capabilities.map((c) => c.name).sort()).toEqual(['__proto__', 'constructor', 'prototype']);
    for (const c of r.capabilities) expect(c.requirements).toEqual([{ text: 'x', line: 1 }]);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
  });

  it('cleans a name for display and keeps the on-disk name for the lookup (R6)', async () => {
    // A right-to-left override, a zero-width space, and a very long name.
    const bidi = 'au\u202Eth';
    const zw = 'pro\u200Bfile';
    const long = 'x'.repeat(200);
    const names = [bidi, zw, long];
    const tree = Object.fromEntries(names.map((n) => [`specs/${n}/spec.md`, '### Requirement: x']));
    const r = await loadSpecs('/root', fakeReader(tree, names));
    const byName = new Map(r.capabilities.map((c) => [c.name, c]));
    // The on-disk name is untouched, because it is what a path is built from.
    expect(byName.get(bidi)!.name).toBe(bidi);
    expect(byName.get(bidi)!.label).toBe('auth');
    expect(byName.get(zw)!.label).toBe('profile');
    expect(byName.get(long)!.label).toHaveLength(80);
  });

  it('keeps two capabilities differing only in case (R6, 5.8)', async () => {
    const names = ['Auth', 'auth'];
    const tree = { 'specs/Auth/spec.md': '### Requirement: upper', 'specs/auth/spec.md': '### Requirement: lower' };
    const reader = {
      listDirs: async () => names,
      // Exact-match, so the two names are genuinely distinct entries here. On a
      // case-insensitive filesystem the OS would give only one name, which is
      // why the walk keys on the name it was handed and never folds case.
      readIfExists: async (file: string) => {
        const key = file.replace(/\\/g, '/');
        return Object.entries(tree).find(([k]) => key.endsWith(k))?.[1];
      },
    };
    const r = await loadSpecs('/root', reader);
    expect(r.capabilities.map((c) => c.name)).toEqual(['Auth', 'auth']);
    // Each keeps its own path: neither silently captures the other's link.
    expect(r.capabilities.map((c) => c.file)).toEqual(['openspec/specs/Auth/spec.md', 'openspec/specs/auth/spec.md']);
    expect(r.capabilities.map((c) => c.requirements[0]!.text)).toEqual(['upper', 'lower']);
  });

  it('keeps two capabilities differing only in Unicode normalisation (R6, 5.8)', async () => {
    const nfc = 'caf\u00e9'; // é as one code point
    const nfd = 'cafe\u0301'; // e + combining acute
    expect(nfc).not.toBe(nfd);
    const names = [nfc, nfd];
    const tree = Object.fromEntries(names.map((n, i) => [`specs/${n}/spec.md`, `### Requirement: r${i}`]));
    const r = await loadSpecs('/root', fakeReader(tree, names));
    expect(r.capabilities).toHaveLength(2);
    expect(new Set(r.capabilities.map((c) => c.file)).size).toBe(2);
  });

  it('keeps two capabilities whose cleaned labels collide, and warns (R6)', async () => {
    const plain = 'auth';
    const sneaky = 'au\u200Bth'; // cleans to the same label
    const names = [plain, sneaky];
    const tree = Object.fromEntries(names.map((n) => [`specs/${n}/spec.md`, '### Requirement: x']));
    const r = await loadSpecs('/root', fakeReader(tree, names));
    expect(r.capabilities).toHaveLength(2);
    // Each links to its own folder; neither captures the other's path.
    expect(new Set(r.capabilities.map((c) => c.file)).size).toBe(2);
    expect(r.warnings.some((w) => w.message.includes('look the same on screen'))).toBe(true);
  });
});

describe('loadRepo reads merged specs', () => {
  it('fills capabilities from openspec/specs (3.1)', async () => {
    const d = await repo();
    await cap(d, 'auth', SPEC);
    await cap(d, 'billing', '### Requirement: Invoices are sent\n');
    const r = await loadRepo(d);
    expect(r.capabilities.map((c) => c.name)).toEqual(['auth', 'billing']);
    expect(r.capabilities[0]!.requirements).toHaveLength(2);
  });

  it('says nothing is wrong when a repo has no merged specs (3.4)', async () => {
    const d = await repo();
    const r = await loadRepo(d);
    // An ordinary state, not a parse failure: specs may all live in open changes.
    expect(r.capabilities).toEqual([]);
    expect(r.warnings.filter((w) => w.file.startsWith('openspec/specs'))).toEqual([]);
  });

  it('does not follow a symlinked capability folder or spec.md (R3)', async () => {
    const d = await repo();
    const outside = path.join(d, 'outside');
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, 'spec.md'), '### Requirement: leaked\n');
    await cap(d, 'real', '### Requirement: fine\n');
    let linked = true;
    try {
      await symlink(outside, path.join(d, 'openspec/specs/leak'), 'dir');
      await symlink(path.join(outside, 'spec.md'), path.join(d, 'openspec/specs/real/other.md'), 'file');
    } catch {
      linked = false; // Windows without Developer Mode refuses this.
    }
    const r = await loadRepo(d);
    expect(r.capabilities.map((c) => c.name)).toEqual(['real']);
    expect(r.capabilities[0]!.requirements.map((q) => q.text)).toEqual(['fine']);
    if (linked) {
      // The symlinked folder is simply not a capability: listDirs filters on
      // isDirectory(), which does not follow a link to a directory. There is no
      // warning because there is nothing to warn about — the entry never looked
      // like a capability folder in the first place.
      expect(r.capabilities.some((c) => c.name === 'leak')).toBe(false);
      // And nothing from outside the root reached the requirements.
      expect(r.capabilities.flatMap((c) => c.requirements.map((q) => q.text))).not.toContain('leaked');
    }
  });

  it('does not read a symlinked spec.md (R3, 5.3)', async () => {
    const d = await repo();
    const outside = path.join(d, 'outside.md');
    await writeFile(outside, '### Requirement: leaked\n');
    const dir = path.join(d, 'openspec/specs/sneaky');
    await mkdir(dir, { recursive: true });
    let linked = true;
    try {
      await symlink(outside, path.join(dir, 'spec.md'), 'file');
    } catch {
      linked = false;
    }
    const r = await loadRepo(d);
    if (linked) {
      // readIfExists lstats and requires isFile(), so a link is not a file:
      // the capability is skipped and the outside content never enters.
      expect(r.capabilities).toEqual([]);
      expect(r.warnings.some((w) => w.message.includes('leaked'))).toBe(false);
    }
  });

  it('leaves openspec/ untouched while reading it (R10, 4.5)', async () => {
    const d = await repo();
    await cap(d, 'auth', SPEC);
    const file = path.join(d, 'openspec/specs/auth/spec.md');
    const { readFileSync, statSync } = await import('node:fs');
    const before = { text: readFileSync(file, 'utf8'), size: statSync(file).size };
    await loadRepo(d);
    expect({ text: readFileSync(file, 'utf8'), size: statSync(file).size }).toEqual(before);
  });

  it('skips a spec.md that is too big, and warns', async () => {
    const d = await repo();
    await cap(d, 'huge', `### Requirement: x\n${'y'.repeat(2 * 1024 * 1024 + 1)}`);
    const r = await loadRepo(d);
    expect(r.capabilities).toEqual([]);
    const ws: ParseWarning[] = r.warnings.filter((w) => w.message.includes('larger than'));
    expect(ws).toHaveLength(1);
  });
});
