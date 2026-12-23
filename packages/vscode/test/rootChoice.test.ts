/**
 * The vscode-free half of choosing a plan folder: which candidate wins, which
 * shapes are refused, and what counts as inside the workspace.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { chooseRoot, isInWorkspace } from '../src/rootChoice.js';

const win = process.platform === 'win32';
const abs = (...p: string[]) => (win ? path.join('C:\\', ...p) : path.join('/', ...p));

describe('chooseRoot', () => {
  it('uses the setting when nothing else offers a folder, and reports where it came from', () => {
    const r = chooseRoot({ setting: abs('plans'), openSpecFolder: undefined });
    expect(r).toEqual({ root: abs('plans'), source: 'setting' });
  });

  it('prefers a workspace folder with its own openspec/ over the machine setting', () => {
    // The setting is per machine, shared by every window. A repo opened with its
    // own plan shows that plan, rather than whichever folder was last picked in
    // some other window.
    const r = chooseRoot({ setting: abs('plans'), openSpecFolder: abs('code') });
    expect(r).toEqual({ root: abs('code'), source: 'workspace' });
  });

  it('prefers this window\u2019s pin over both the workspace and the setting', () => {
    const r = chooseRoot({ pinned: abs('pinned'), setting: abs('plans'), openSpecFolder: abs('code') });
    expect(r).toEqual({ root: abs('pinned'), source: 'pinned' });
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['a tab', '\t'],
  ])('ignores a pin that is %s', (_n, pinned) => {
    const r = chooseRoot({ pinned, setting: '', openSpecFolder: abs('code') });
    expect(r).toEqual({ root: abs('code'), source: 'workspace' });
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['a tab', '\t'],
  ])('falls back to the workspace scan when the setting is %s', (_n, setting) => {
    const r = chooseRoot({ setting, openSpecFolder: abs('code') });
    expect(r).toEqual({ root: abs('code'), source: 'workspace' });
  });

  it('is undefined when neither the setting nor the workspace offers a folder', () => {
    expect(chooseRoot({ setting: '', openSpecFolder: undefined })).toBeUndefined();
    expect(chooseRoot({ setting: undefined, openSpecFolder: undefined })).toBeUndefined();
  });

  it('trims both stored paths, so a stray space does not make a different folder', () => {
    expect(chooseRoot({ setting: `  ${abs('plans')}  `, openSpecFolder: undefined })).toEqual({ root: abs('plans'), source: 'setting' });
    expect(chooseRoot({ pinned: `  ${abs('pinned')}  `, setting: '', openSpecFolder: abs('code') })).toEqual({ root: abs('pinned'), source: 'pinned' });
  });

  it.each([
    ['a UNC path', '\\\\server\\share\\plans'],
    ['an extended-length path', '\\\\?\\C:\\plans'],
    ['a device path', '\\\\.\\pipe\\plans'],
    ['a relative path', 'plans'],
    ['a dot path', './plans'],
  ])('reports %s as an error rather than throwing', (_n, bad) => {
    // An error, not a fallback: a stored path the user can see should be
    // explained, not silently replaced by a different folder.
    for (const r of [chooseRoot({ setting: bad, openSpecFolder: undefined }), chooseRoot({ pinned: bad, setting: '', openSpecFolder: abs('code') })]) {
      expect(r).toHaveProperty('error');
      expect(typeof (r as { error: string }).error).toBe('string');
    }
  });

  it('a bad pin does not fall back to the workspace folder', () => {
    const r = chooseRoot({ pinned: '\\\\server\\share', setting: '', openSpecFolder: abs('code') });
    expect(r).not.toHaveProperty('root');
  });
});

describe('isInWorkspace', () => {
  const ws = abs('code', 'app');

  it('matches the folder itself', () => {
    expect(isInWorkspace(ws, [ws])).toBe(true);
  });

  it('matches a folder inside it', () => {
    expect(isInWorkspace(path.join(ws, 'docs', 'plans'), [ws])).toBe(true);
  });

  it('does not match a sibling, or a folder whose name merely starts the same', () => {
    expect(isInWorkspace(abs('code', 'other'), [ws])).toBe(false);
    // `C:\code\app-2` must not count as inside `C:\code\app`.
    expect(isInWorkspace(abs('code', 'app-2'), [ws])).toBe(false);
  });

  it('does not match a parent of the workspace folder', () => {
    expect(isInWorkspace(abs('code'), [ws])).toBe(false);
  });

  it('is false with no workspace folders at all', () => {
    expect(isInWorkspace(ws, [])).toBe(false);
  });

  it('matches against any of several workspace folders', () => {
    expect(isInWorkspace(abs('other', 'plans'), [ws, abs('other')])).toBe(true);
  });

  it.runIf(win)('ignores case and separator style on Windows', () => {
    expect(isInWorkspace('c:/CODE/App/plans', [ws])).toBe(true);
  });

  it.runIf(!win)('is case-sensitive off Windows', () => {
    expect(isInWorkspace(abs('code', 'APP'), [ws])).toBe(false);
  });
});
