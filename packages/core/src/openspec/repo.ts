import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Change, OpenSpecRepo, ParseWarning } from '../types.js';
import { parseDeltas } from './deltas.js';
import { loadSpecs } from './specs.js';
import { parseTags } from './tags.js';
import { parseTasks } from './tasks.js';
import { extractPaths } from './text.js';
import { MAX_FILE_BYTES, tooBigMessage } from '../fs/limits.js';

async function readIfExists(file: string, warnings: ParseWarning[], root: string): Promise<string | undefined> {
  try {
    const st = await fs.lstat(file);
    if (!st.isFile()) return undefined;
    if (st.size > MAX_FILE_BYTES) {
      warnings.push({ file: rel(root, file), message: tooBigMessage(st.size) });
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

/** Earliest date an archive folder is believed: OpenSpec did not exist before it. */
const EARLIEST_ARCHIVE = '2000-01-01';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Is `YYYY-MM-DD` a real calendar date, and a plausible one? The shape alone
 * accepts `2026-02-30`, which `new Date` rolls forward to March 1.
 */
export function isRealArchiveDate(value: string, today = new Date()): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // UTC throughout: the folder name carries no zone, and a local-time build
  // would shift the day either side of midnight depending on the reader.
  const when = new Date(Date.UTC(y, mo - 1, d));
  if (Number.isNaN(when.getTime())) return false;
  // The round-trip is what catches 2026-02-30: Date rolls it to 2026-03-01,
  // whose month and day no longer match what was asked for.
  if (when.getUTCFullYear() !== y || when.getUTCMonth() !== mo - 1 || when.getUTCDate() !== d) return false;
  if (value < EARLIEST_ARCHIVE) return false;
  // One day of slack, so a repo archived in a timezone ahead of this reader's
  // is not called a forgery.
  const limit = new Date(today.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return value <= limit;
}

export async function loadChange(root: string, dir: string, archived: boolean): Promise<{ change: Change; warnings: ParseWarning[] }> {
  const warnings: ParseWarning[] = [];
  const folder = path.basename(dir);
  let id = folder;
  let archivedAt: string | undefined;
  if (archived) {
    const m = ARCHIVE_NAME.exec(folder);
    if (m && isRealArchiveDate(m[1]!)) {
      archivedAt = m[1];
      id = m[2]!;
    } else if (m) {
      // The shape matched but the date is not real or not plausible. Treating
      // it as undated is the honest answer: the whole folder name stays the id,
      // so nothing is lost, and the finished view groups it with the rest of
      // the work whose finish date nobody recorded.
      warnings.push({ file: rel(root, dir), message: `archive folder names ${m[1]}, which is not a real date; treating it as undated` });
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
    return { root: absRoot, changes: [], capabilities: [], warnings };
  }

  // The same link-refusing primitives the changes tree is read with (R3):
  // listDirs filters on isDirectory() and readIfExists on lstat + isFile(), so
  // no symlink or Windows junction under specs/ is ever followed.
  const specs = await loadSpecs(absRoot, {
    listDirs,
    readIfExists: (file, ws) => readIfExists(file, ws, absRoot),
  });
  warnings.push(...specs.warnings);

  const active = (await listDirs(changesDir)).filter((d) => d !== 'archive');
  const archived = await listDirs(archiveDir);
  const loaded = await Promise.all([
    ...active.map((d) => loadChange(absRoot, path.join(changesDir, d), false)),
    ...archived.map((d) => loadChange(absRoot, path.join(archiveDir, d), true)),
  ]);
  for (const l of loaded) warnings.push(...l.warnings);
  return { root: absRoot, changes: loaded.map((l) => l.change), capabilities: specs.capabilities, warnings };
}
