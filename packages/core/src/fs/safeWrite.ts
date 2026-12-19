import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { isPathInside } from './paths.js';

/**
 * Every file SpecSquad writes into a user's repo goes through here.
 * Allowed targets:
 *   <root>/.specsquad/**
 *   <root>/.claude/agents/specsquad-*.md
 * Paths are resolved, must stay inside those roots, and no existing
 * component of the path may be a symlink (so a planted link cannot
 * redirect a write outside the repo).
 */
export class UnsafePathError extends Error {}

// Windows: no alternate data streams, reserved characters, trailing dot/space, or device names.
const BAD_SEGMENT = /[:<>"|?*\x00-\x1f]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
const AGENT_FILE = /^specsquad-[a-z0-9-]{1,40}\.md$/;

/** `\\?\C:\...` (normalisation off) and `\\.\pipe\...` (devices, not files). */
const EXTENDED_OR_DEVICE = /^[\\/][\\/][?.][\\/]/;
/**
 * `\\server\share`: reads and writes would cross the network.
 * `?` and `.` are excluded so this does not also match the prefixes above,
 * which get their own message and would otherwise mask this one in a test.
 */
const UNC = /^[\\/][\\/][^\\/?.]/;
/** `C:` or `C:\`, i.e. a drive with nothing after it. */
const DRIVE_ONLY = /^[a-z]:[\\/]*$/i;

/**
 * Check a repo root before it is used for reading or writing.
 *
 * `checkTarget` only ever validated the part *below* the root, because the root
 * came from a folder the user had already opened in their editor. Once the root
 * itself is chosen (a setting, a folder picker) it is an input too, and an odd
 * shape changes where a write lands: `\\?\C:\...` turns Win32 normalisation off,
 * so what we reason about and what the syscall does diverge; `\\.\...` names a
 * device; a UNC path goes to another host; a bare drive root puts `.specsquad/`
 * at the top of the disk; and a trailing dot or space resolves somewhere other
 * than it displays, so a confirmation prompt would not name the real target.
 *
 * Returns the resolved root, which callers should use from then on, so the
 * prompt, the watcher and the writer all talk about the same string.
 */
export function assertSafeRoot(root: string): string {
  if (typeof root !== 'string' || root.trim() === '') throw new UnsafePathError('no folder given');
  if (EXTENDED_OR_DEVICE.test(root)) throw new UnsafePathError(`extended-length and device paths are not allowed: ${root}`);
  if (UNC.test(root)) throw new UnsafePathError(`network (UNC) paths are not allowed: ${root}`);
  // Relative would resolve against the process's working directory, which a host does not control.
  if (!path.isAbsolute(root)) throw new UnsafePathError(`folder must be an absolute path: ${root}`);
  const abs = path.resolve(root);
  // `\plans` and `/plans` are absolute to `path.isAbsolute` but name no drive, so
  // they resolve onto whichever drive the process happens to be on: the folder
  // written to is then not the one that was typed or shown. Common by accident,
  // from a path copied off a POSIX machine.
  // Tested on the given path, not on `abs`: `path.resolve` has already supplied
  // the current drive by then, so the difference is no longer visible.
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(root)) {
    throw new UnsafePathError(`folder must name a drive: ${root} resolves to ${abs}`);
  }
  if (DRIVE_ONLY.test(abs) || abs === path.sep) throw new UnsafePathError(`refusing to use a filesystem root: ${abs}`);
  // Skip the drive/leading separator: every Windows drive contains the ':' that BAD_SEGMENT rejects.
  const { root: prefix } = path.parse(abs);
  for (const seg of abs.slice(prefix.length).split(/[\\/]+/)) {
    if (seg && BAD_SEGMENT.test(seg)) throw new UnsafePathError(`unsafe folder name "${seg}" in ${abs}`);
  }
  return abs;
}

/**
 * The root must be a real directory, not a link to one.
 *
 * `assertNoSymlinks` walks downward from the root and so never inspected the
 * root itself. A junction in the root's own path would redirect every write
 * outside the folder the user picked, with no error.
 */
export async function assertRealRoot(root: string): Promise<string> {
  const abs = assertSafeRoot(root);
  let st;
  try {
    st = await fs.lstat(abs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new UnsafePathError(`folder does not exist: ${abs}`);
    throw e;
  }
  // The root's own last component only. A junction or symlink here is what
  // redirects every write out of the folder that was chosen and confirmed, and
  // `isSymbolicLink` is true for a Windows junction, so this is the case worth
  // refusing. Ancestors are deliberately left alone: Windows ships ten
  // junctions in every user profile (`My Documents` -> `Documents`), macOS has
  // `/tmp` -> `/private/tmp`, and Linux has bind mounts, so refusing a linked
  // ancestor would reject ordinary folders for something the OS did. An
  // attacker who can swap a directory high in the user's path already has more
  // than `.specsquad/`.
  if (st.isSymbolicLink()) throw new UnsafePathError(`refusing to use a linked folder: ${abs}`);
  if (!st.isDirectory()) throw new UnsafePathError(`not a folder: ${abs}`);
  // Resolve the ancestors once and hand that back, so the confirmation prompt,
  // the watcher and the writer all name the same real directory, with no links
  // left above it for `checkTarget` to reason around.
  return fs.realpath(abs);
}

export function checkTarget(root: string, relPath: string): string {
  if (path.isAbsolute(relPath)) throw new UnsafePathError(`absolute path not allowed: ${relPath}`);
  const absRoot = path.resolve(root);
  const target = path.resolve(absRoot, relPath);
  const relFromRoot = path.relative(absRoot, target);
  // `isPathInside`, not a `startsWith('..')` test: that one also rejects a
  // legitimate folder *named* `..foo`, whose relative path begins with `..`.
  if (!isPathInside(absRoot, target)) {
    throw new UnsafePathError(`path escapes the repo: ${relPath}`);
  }
  const parts = relFromRoot.split(path.sep);
  for (const seg of [...parts, ...relPath.split(/[\\/]/)]) {
    if (seg && seg !== '.' && seg !== '..' && BAD_SEGMENT.test(seg)) {
      throw new UnsafePathError(`unsafe path segment "${seg}" in ${relPath}`);
    }
  }
  const ok =
    (parts[0] === '.specsquad' && parts.length >= 2) ||
    (parts.length === 3 && parts[0] === '.claude' && parts[1] === 'agents' && AGENT_FILE.test(parts[2]!));
  if (!ok) throw new UnsafePathError(`SpecSquad may not write ${relFromRoot.split(path.sep).join('/')}`);
  return target;
}

async function assertNoSymlinks(root: string, target: string): Promise<void> {
  const absRoot = path.resolve(root);
  const parts = path.relative(absRoot, target).split(path.sep);
  let cur = absRoot;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = await fs.lstat(cur);
      if (st.isSymbolicLink()) throw new UnsafePathError(`refusing to write through symlink: ${cur}`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; // rest does not exist yet
      throw e;
    }
  }
}

/**
 * The same checks as a write (allowed target, no symlink on the way), without writing.
 * For hosts that let the user save the file themselves, e.g. in an editor.
 */
export async function checkWritable(root: string, relPath: string): Promise<string> {
  const realRoot = await assertRealRoot(root);
  const target = checkTarget(realRoot, relPath);
  await assertNoSymlinks(realRoot, target);
  return target;
}

async function prepare(root: string, relPath: string): Promise<string> {
  // Validate first and derive everything from the returned root, so the check,
  // the target and the symlink walk cannot disagree about which folder this is.
  // Re-checked on every write, not just at session start: a folder can be
  // replaced by a link after it was approved.
  //
  // A link at the root is caught here and again by `assertNoSymlinks`, which
  // walks `<root>/.specsquad` and so meets the same link: measured, either alone
  // blocks that write. This call is still the only thing that rejects a bad root
  // *shape* (UNC, device, no drive), which the walk below knows nothing about.
  const realRoot = await assertRealRoot(root);
  const target = checkTarget(realRoot, relPath);
  await assertNoSymlinks(realRoot, target);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await assertNoSymlinks(realRoot, target);
  return target;
}

/** Atomic replace: write a temp file next to the target, then rename. */
export async function safeWriteFile(root: string, relPath: string, content: string): Promise<void> {
  const target = await prepare(root, relPath);
  const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmp, content, { encoding: 'utf8', flag: 'wx' });
  try {
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

/**
 * Append by read + atomic replace, so a planted hard link or a swapped path
 * is never written through. Adds a newline first if the file lacks one.
 * Fine for the small, append-only files SpecSquad keeps.
 */
export async function safeAppendFile(root: string, relPath: string, content: string): Promise<void> {
  const target = await prepare(root, relPath);
  let existing = '';
  try {
    const st = await fs.lstat(target);
    if (!st.isFile()) throw new UnsafePathError(`not a regular file: ${relPath}`);
    existing = await fs.readFile(target, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const sep = existing && !existing.endsWith('\n') ? '\n' : '';
  await safeWriteFile(root, relPath, existing + sep + content);
}

export async function safeRemoveFile(root: string, relPath: string): Promise<void> {
  const realRoot = await assertRealRoot(root);
  const target = checkTarget(realRoot, relPath);
  await assertNoSymlinks(realRoot, target);
  await fs.rm(target, { force: true });
}
