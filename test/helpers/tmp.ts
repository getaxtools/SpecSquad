import { mkdtemp, realpath } from 'node:fs/promises';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * A temp directory whose path is already canonical.
 *
 * `os.tmpdir()` can hand back a Windows 8.3 short name: on a GitHub runner the
 * profile is `runneradmin`, so `tmpdir()` reads `C:\Users\RUNNER~1\...`. Core
 * resolves a root with `fs/promises.realpath`, which expands that to the long
 * name — unlike `fs.realpathSync`, which leaves it alone — so a test that keeps
 * the raw `tmpdir()` string compares a short path against a long one: it fails
 * on CI and passes on any machine whose user name is under 9 characters.
 *
 * Canonicalising here, once, means every test works in a real directory and
 * compares like with like. Use these instead of `mkdtemp(path.join(tmpdir()…))`.
 */
export async function mkdtempReal(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(await realpath(tmpdir()), prefix)));
}

/** Sync twin of {@link mkdtempReal}, for the few tests that cannot await. */
export function mkdtempRealSync(prefix: string): string {
  // `realpathSync` keeps 8.3 names, so the async `realpath` sets the canonical
  // form here too; this stays in step with what core returns.
  return realpathSync.native(mkdtempSync(path.join(realpathSync.native(tmpdir()), prefix)));
}
