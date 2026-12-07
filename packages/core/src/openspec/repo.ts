import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Change, OpenSpecRepo, ParseWarning } from '../types.js';
import { parseDeltas } from './deltas.js';
import { parseTags } from './tags.js';
import { parseTasks } from './tasks.js';
import { extractPaths } from './text.js';

const MAX_FILE_BYTES = 2 * 1024 * 1024;

async function readIfExists(file: string, warnings: ParseWarning[], root: string): Promise<string | undefined> {
  try {
    const st = await fs.lstat(file);
    if (!st.isFile()) return undefined;
    if (st.size > MAX_FILE_BYTES) {
      warnings.push({ file: rel(root, file), message: `skipped: larger than ${MAX_FILE_BYTES} bytes` });
      return undefined;
    }
    return await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

async function listDirs(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

function rel(root: string, p: string): string {
  return path.relative(root, p).split(path.sep).join('/');
}

const ARCHIVE_NAME = /^(\d{4}-\d{2}-\d{2})-(.+)$/;

export async function loadChange(root: string, dir: string, archived: boolean): Promise<{ change: Change; warnings: ParseWarning[] }> {
  const warnings: ParseWarning[] = [];
  const folder = path.basename(dir);
  let id = folder;
  let archivedAt: string | undefined;
  if (archived) {
    const m = ARCHIVE_NAME.exec(folder);
    if (m) {
      archivedAt = m[1];
      id = m[2]!;
    }
  }

  const [proposal, design, tasksSrc] = await Promise.all([
    readIfExists(path.join(dir, 'proposal.md'), warnings, root),
    readIfExists(path.join(dir, 'design.md'), warnings, root),
    readIfExists(path.join(dir, 'tasks.md'), warnings, root),
  ]);

  const deltas = [];
  const specsDir = path.join(dir, 'specs');
  for (const capability of await listDirs(specsDir)) {
    const src = await readIfExists(path.join(specsDir, capability, 'spec.md'), warnings, root);
    if (src !== undefined) deltas.push(...parseDeltas(capability, src));
  }

  const change: Change = {
    id,
    dir: rel(root, dir),
    archived,
    hasProposal: proposal !== undefined,
    hasDesign: design !== undefined,
    tags: proposal ? parseTags(proposal) : [],
    designPaths: design ? extractPaths(design) : [],
    deltas,
    tasks: tasksSrc ? parseTasks(id, tasksSrc) : [],
  };
  if (archivedAt) change.archivedAt = archivedAt;
  if (!proposal) warnings.push({ file: change.dir, message: 'change has no proposal.md' });
  return { change, warnings };
}

/** Read every active and archived change under <root>/openspec/changes. */
export async function loadRepo(root: string): Promise<OpenSpecRepo> {
  const absRoot = path.resolve(root);
  const changesDir = path.join(absRoot, 'openspec', 'changes');
  const archiveDir = path.join(changesDir, 'archive');
  const warnings: ParseWarning[] = [];

  try {
    await fs.access(path.join(absRoot, 'openspec'));
  } catch {
    warnings.push({ file: 'openspec', message: 'no openspec/ folder found' });
    return { root: absRoot, changes: [], warnings };
  }

  const active = (await listDirs(changesDir)).filter((d) => d !== 'archive');
  const archived = await listDirs(archiveDir);
  const loaded = await Promise.all([
    ...active.map((d) => loadChange(absRoot, path.join(changesDir, d), false)),
    ...archived.map((d) => loadChange(absRoot, path.join(archiveDir, d), true)),
  ]);
  for (const l of loaded) warnings.push(...l.warnings);
  return { root: absRoot, changes: loaded.map((l) => l.change), warnings };
}
