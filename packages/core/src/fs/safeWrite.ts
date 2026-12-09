import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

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

export function checkTarget(root: string, relPath: string): string {
  if (path.isAbsolute(relPath)) throw new UnsafePathError(`absolute path not allowed: ${relPath}`);
  const absRoot = path.resolve(root);
  const target = path.resolve(absRoot, relPath);
  const relFromRoot = path.relative(absRoot, target);
  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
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
  const target = checkTarget(root, relPath);
  await assertNoSymlinks(root, target);
  return target;
}

async function prepare(root: string, relPath: string): Promise<string> {
  const target = checkTarget(root, relPath);
  await assertNoSymlinks(root, target);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await assertNoSymlinks(root, target);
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
  const target = checkTarget(root, relPath);
  await assertNoSymlinks(root, target);
  await fs.rm(target, { force: true });
}
