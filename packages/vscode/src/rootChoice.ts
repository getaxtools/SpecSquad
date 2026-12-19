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
export type RootSource = 'setting' | 'workspace';

export interface RootChoice {
  root: string;
  source: RootSource;
}

/**
 * `specsquad.rootPath` wins over the workspace scan: a user who set it has said
 * where the plan is, and a workspace that happens to hold an `openspec/` folder
 * should not quietly win over that. Blank (the default, and what clearing the
 * setting leaves) falls back, so the setting never has to be deleted to go back
 * to the old behaviour.
 *
 * Returns the reason as a string rather than throwing: a bad setting is a thing
 * to show the user, not a crash on activation. Shape only — `assertRealRoot`
 * touches the disk and is the host's job, after any confirmation.
 */
export function chooseRoot(opts: { setting: string | undefined; openSpecFolder: string | undefined }): RootChoice | { error: string } | undefined {
  const setting = (opts.setting ?? '').trim();
  if (setting) {
    try {
      return { root: assertSafeRoot(setting), source: 'setting' };
    } catch (e) {
      // Only our own refusal becomes a message; anything else is a real fault.
      if (e instanceof UnsafePathError) return { error: e.message };
      throw e;
    }
  }
  if (opts.openSpecFolder === undefined) return undefined;
  return { root: opts.openSpecFolder, source: 'workspace' };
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
