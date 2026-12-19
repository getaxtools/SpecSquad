import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPathInside } from '../src/fs/paths.js';

const win = process.platform === 'win32';
const abs = (...p: string[]) => (win ? path.join('C:\\', ...p) : path.join('/', ...p));

describe('isPathInside', () => {
  const parent = abs('ws');

  it('is true for the folder itself', () => {
    expect(isPathInside(parent, parent)).toBe(true);
  });

  it.each([
    ['a direct child', abs('ws', 'a')],
    ['a deep child', abs('ws', 'a', 'b', 'c.md')],
    ['a dotted child', abs('ws', '.specsquad')],
  ])('is true for %s', (_n, child) => {
    expect(isPathInside(parent, child)).toBe(true);
  });

  it.each([
    ['a child named ..foo', abs('ws', '..foo')],
    ['a child named ...hidden', abs('ws', '...hidden')],
    ['a deep path under ..foo', abs('ws', '..foo', 'tasks.md')],
  ])('is true for %s, which a startsWith("..") test gets wrong', (_n, child) => {
    // The whole reason this helper exists: `path.relative` returns "..foo" here,
    // and testing the prefix alone would call a legitimate child an escape.
    expect(path.relative(parent, child).startsWith('..')).toBe(true);
    expect(isPathInside(parent, child)).toBe(true);
  });

  it.each([
    ['the parent directory', abs('ws', '..')],
    ['a sibling', abs('other')],
    ['a sibling sharing a prefix', abs('ws-2')],
    ['a sibling sharing a longer prefix', abs('wsx')],
    ['an ancestor', abs()],
  ])('is false for %s', (_n, child) => {
    expect(isPathInside(parent, child)).toBe(false);
  });

  it('is false for a traversal that climbs out and back past the parent', () => {
    expect(isPathInside(parent, path.join(parent, '..', 'other'))).toBe(false);
  });

  it('is true for a traversal that stays inside after normalising', () => {
    expect(isPathInside(parent, path.join(parent, 'a', '..', 'b'))).toBe(true);
  });

  it.runIf(win)('is false across drives', () => {
    expect(isPathInside('C:\\ws', 'D:\\ws\\a')).toBe(false);
  });

  it('does not follow links: a resolved path is the caller\u2019s job', () => {
    // Documented behaviour, relied on by the extension, which passes the
    // canonical path precisely because this function cannot see through a link.
    expect(isPathInside(parent, abs('ws', 'link'))).toBe(true);
  });
});
