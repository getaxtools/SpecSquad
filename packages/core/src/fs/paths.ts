import path from 'node:path';

/**
 * True when `child` is `parent` itself or sits somewhere beneath it.
 *
 * One implementation, because the same question is asked in several places (the
 * write guard, the board's open-file check, the extension's "is this plan folder
 * in the workspace?") and the obvious spelling has a trap: `path.relative`
 * returns `..foo` for a child *named* `..foo`, so testing
 * `rel.startsWith('..')` calls that child an escape. Measured, with
 * `parent = C:\ws`:
 *
 *     child            rel          startsWith('..')   this function
 *     C:\ws\..foo      "..foo"      outside (wrong)    inside
 *     C:\ws\..         ".."         outside            outside
 *     C:\other         "..\other"   outside            outside
 *
 * Only `..` exactly, or a `..` followed by a separator, is a step upwards.
 *
 * Both paths are used as given: resolve or canonicalise them first if that
 * matters. A link is not followed, so a junction inside `parent` counts as
 * inside it even though it leads elsewhere — callers that care must pass
 * already-resolved paths.
 */
export function isPathInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`);
}
