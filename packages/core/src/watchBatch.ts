import path from 'node:path';

/**
 * Host-independent batching for file-watching hosts.
 *
 * Both long-lived hosts watch the same two folders and feed `ProjectStore`: the
 * VS Code extension through `createFileSystemWatcher`, the CLI through Node's
 * recursive `fs.watch`. Creating the watchers is host glue and stays in each
 * host; deciding which paths count, when to coalesce them, when a full reload is
 * cheaper and when to give up is policy, so it lives here.
 *
 * Two measured behaviours of Node's recursive `fs.watch` shape this (Node 24,
 * Windows 11):
 *
 *  - Deleting the watched tree makes it emit `rename` forever (~37k events/s)
 *    with no `error` and no `close`. A debounce that restarts its timer on every
 *    event therefore never fires: the host goes quiet while still looking alive.
 *    `Batcher` also flushes at MAX_DELAY_MS after a batch's first event, so a
 *    continuous stream still produces updates.
 *  - Event filenames are relative to the watched folder, use the platform
 *    separator, and the same write often arrives twice. Paths are collected in a
 *    Set and normalised before `ProjectStore` sees them.
 */

/** Idle time before a batch is flushed. */
export const DEBOUNCE_MS = 250;
/** A batch is flushed this long after its first event even if events keep coming. */
export const MAX_DELAY_MS = 1000;
/** More pending paths than this and a full reload is cheaper, and bounded. */
export const MAX_BATCH = 1000;
/** This many events in one second means the tree is gone or churning: stop. */
export const STORM_EVENTS_PER_SEC = 10000;

/**
 * Folders a host watches, relative to the repo root.
 *
 * `openspec/specs` is watched as well as `openspec/changes`: merged specs are
 * read into capabilities, so an edit there changes what the product shows, and
 * without it the store would never hear of one. `classifyPath` maps any path
 * under it to a full reload, because one edit can add, rename or remove a
 * capability and there is no smaller unit than the tree.
 */
export const WATCH_DIRS = ['openspec/changes', 'openspec/specs', '.specsquad'] as const;

/** `\\?\C:\...` and `\\.\pipe\...`: Windows reports these when the watched folder itself goes. */
const EXTENDED_LENGTH = /^[\\/][\\/][?.][\\/]/;
/** A bare drive letter prefix, which `path.isAbsolute` misses on POSIX. */
const DRIVE_LETTER = /^[a-z]:/i;
const SEPARATOR = /[\\/]+/;

/** True for a filename that is not a plain relative path inside the watched folder. */
function isOutsideName(filename: string): boolean {
  return path.isAbsolute(filename) || EXTENDED_LENGTH.test(filename) || DRIVE_LETTER.test(filename);
}

/**
 * Turn a watch event's filename into a repo-relative path with forward slashes.
 *
 * Returns undefined for anything that is not a plain relative path inside the
 * watched folder: an absent filename, an absolute or extended-length path, or
 * any `.`/`..` segment. Those say something about the root rather than naming a
 * file to read, and the caller handles them separately. The result is built by
 * joining checked segments, never by `path.join`/`path.resolve`, so no later
 * normalisation can collapse a `..` that was just rejected.
 */
export function toRepoPath(watchDir: string, filename: string | null | undefined): string | undefined {
  if (typeof filename !== 'string' || filename === '') return undefined;
  if (filename.includes('\0')) return undefined;
  if (isOutsideName(filename)) return undefined;
  const segments = filename.split(SEPARATOR).filter((s) => s !== '');
  if (!segments.length) return undefined;
  for (const s of segments) if (s === '.' || s === '..') return undefined;
  return [watchDir, ...segments].join('/');
}

/** True for a filename that says something happened to the watched folder itself. */
export function isRootSignal(watchDir: string, filename: string | null | undefined): boolean {
  if (typeof filename !== 'string' || filename === '') return false;
  if (isOutsideName(filename)) return true;
  return filename === path.basename(watchDir);
}

/** One batch of work: either named paths, or a request to reload everything. */
export type Flush = { paths: string[]; full: boolean };

/**
 * Collects changed paths and hands them over in batches.
 *
 * Flushes after DEBOUNCE_MS of quiet or MAX_DELAY_MS after the batch's first
 * event, whichever comes first. Only one flush runs at a time; events that
 * arrive during a flush go into the next batch. Past MAX_BATCH paths the batch
 * is dropped in favour of one full reload, which is bounded work.
 */
export class Batcher {
  private pending = new Set<string>();
  private full = false;
  private idle?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private running = false;
  private again = false;
  private stopped = false;

  constructor(private readonly onFlush: (f: Flush) => Promise<void>) {}

  add(relPath: string): void {
    if (this.stopped) return;
    if (this.pending.size >= MAX_BATCH) {
      this.full = true;
      this.pending.clear();
    } else {
      this.pending.add(relPath);
    }
    this.arm();
  }

  /** Ask for a full reload on the next flush. */
  addFull(): void {
    if (this.stopped) return;
    this.full = true;
    this.pending.clear();
    this.arm();
  }

  private arm(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.flush(), DEBOUNCE_MS);
    this.deadline ??= setTimeout(() => void this.flush(), MAX_DELAY_MS);
  }

  private clearTimers(): void {
    clearTimeout(this.idle);
    clearTimeout(this.deadline);
    this.idle = undefined;
    this.deadline = undefined;
  }

  /** Flush now. Safe to call while a flush is in flight: the next one is queued. */
  async flush(): Promise<void> {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.clearTimers();
    if (!this.pending.size && !this.full) return;
    const batch: Flush = { paths: [...this.pending], full: this.full };
    this.pending.clear();
    this.full = false;
    this.running = true;
    try {
      await this.onFlush(batch);
    } finally {
      this.running = false;
    }
    if (this.again) {
      this.again = false;
      if (this.pending.size || this.full) await this.flush();
    }
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.pending.clear();
  }

  /** Pending path count. */
  get size(): number {
    return this.pending.size;
  }
}

/** Counts events and reports when they arrive faster than a tree that is merely being edited. */
export class StormDetector {
  private count = 0;
  private windowStart = 0;

  constructor(private readonly limit = STORM_EVENTS_PER_SEC, private readonly now: () => number = Date.now) {}

  /** True once the limit is passed inside one second. */
  hit(): boolean {
    const t = this.now();
    if (t - this.windowStart >= 1000) {
      this.windowStart = t;
      this.count = 0;
    }
    this.count++;
    return this.count > this.limit;
  }
}
