/**
 * Which folder the plan is read from, and whether the user has agreed to it.
 *
 * No vscode imports, so it can be unit-tested with vitest: the host passes in
 * the setting, the workspace folders and the stored approvals, and gets back a
 * decision it only has to carry out.
 */
import path from 'node:path';
import { assertSafeRoot, isPathInside, UnsafePathError } from '@specsquad/core';

/** Where a candidate root came from, which decides whether it needs confirming. */
export type RootSource = 'pinned' | 'setting' | 'workspace';

export interface RootChoice {
  root: string;
  source: RootSource;
}

/**
 * Which folder this window shows, most specific first: the folder pinned in
 * this window, then the workspace's own `openspec/`, then the machine setting.
 *
 * `pinned` is this window's own answer, kept in `workspaceState`, so picking a
 * folder here cannot move another window off the plan it was already showing.
 *
 * The workspace scan beats `specsquad.rootPath` because that setting is per
 * machine, shared by every window: a repo opened with its own `openspec/`
 * should show that plan rather than whichever folder was last picked somewhere
 * else. The setting stays as the fallback for a window with no plan of its own,
 * which is the case it was added for. Blank (the default, and what clearing it
 * leaves) simply has nothing to offer.
 *
 * Returns the reason as a string rather than throwing: a bad setting is a thing
 * to show the user, not a crash on activation. Shape only — `assertRealRoot`
 * touches the disk and is the host's job, after any confirmation.
 */
export function chooseRoot(opts: { pinned?: string | undefined; setting: string | undefined; openSpecFolder: string | undefined }): RootChoice | { error: string } | undefined {
  // A pin this window cannot use is reported, never silently replaced by
  // another folder: clearing it should be a decision the user makes knowingly.
  const pinned = (opts.pinned ?? '').trim();
  if (pinned) return checkRoot(pinned, 'pinned');
  if (opts.openSpecFolder !== undefined) return { root: opts.openSpecFolder, source: 'workspace' };
  const setting = (opts.setting ?? '').trim();
  if (setting) return checkRoot(setting, 'setting');
  return undefined;
}

/** The shape check both stored paths share. */
function checkRoot(raw: string, source: RootSource): RootChoice | { error: string } {
  try {
    return { root: assertSafeRoot(raw), source };
  } catch (e) {
    // Only our own refusal becomes a message; anything else is a real fault.
    if (e instanceof UnsafePathError) return { error: e.message };
    throw e;
  }
}

/**
 * True when the folder is one of the open workspace folders, or inside one: the
 * user can already see it, and opening the workspace was itself the act of
 * pointing the editor at it, so SpecSquad does not ask about it again.
 *
 * Must be given the **canonical** path. Measured: a junction inside the
 * workspace, say `<workspace>\link\plans`, compares as inside it while really
 * living anywhere on disk — so checking the path as typed would skip the
 * confirmation for exactly the folder that most needs it. `assertRealRoot`
 * resolves the ancestors, and this runs on its result.
 *
 * This gate fails safe: a wrong answer either way costs one extra confirmation,
 * never an unchecked write, because `safeWrite` confines the writes relative to
 * this same canonical root whatever this returns. Hence the rough edges are
 * acceptable — the comparison is case-folded on Windows but not on macOS, whose
 * default filesystem is also case-insensitive, so a differently-cased path there
 * is asked about once more than it needs to be.
 */
export function isInWorkspace(root: string, folders: readonly string[]): boolean {
  return folders.some((f) => isPathInside(pathKey(f), pathKey(root)));
}

/** One folder's comparison form. Case-folded on Windows, where one folder has several spellings. */
export const pathKey = (p: string) => (process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p));
