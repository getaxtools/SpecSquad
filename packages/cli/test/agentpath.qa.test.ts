/** CLI end-to-end for gen-agents when something that is not a file sits at an agent path. */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../core/test/fixtures/basic', import.meta.url));
const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function copy(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), 'specsquad-cli-ap-'));
  dirs.push(d);
  await cp(FIXTURE, d, { recursive: true });
  return d;
}
const sq = (cwd: string, ...a: string[]) => spawnSync(process.execPath, [CLI, ...a, '--cwd', cwd], { encoding: 'utf8' });

describe('gen-agents with a directory at .claude/agents/specsquad-light.md', () => {
  for (const flags of [[], ['--dry-run'], ['--json']]) {
    it(`exit 1, readable error on stderr, nothing else written (${flags.join(' ') || 'plain'})`, async () => {
      const d = await copy();
      await mkdir(path.join(d, '.claude/agents/specsquad-light.md'), { recursive: true });
      const r = sq(d, 'gen-agents', ...flags);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/specsquad-light\.md cannot be read: (EISDIR|EPERM|EACCES); remove or rename/);
      expect(r.stdout).toBe('');
      expect(await readdir(path.join(d, '.claude/agents'))).toEqual(['specsquad-light.md']);
      expect((await stat(path.join(d, '.claude/agents/specsquad-light.md'))).isDirectory()).toBe(true);
    });
  }
});
