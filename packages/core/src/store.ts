import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readDecisions, type DecisionsState } from './decisions/store.js';
import { assertRealRoot } from './fs/safeWrite.js';
import { loadChange, loadRepo } from './openspec/repo.js';
import { loadPolicy, POLICY_PATH, type PolicyResult } from './policy/load.js';
import { DECISIONS_PATH } from './decisions/store.js';
import { buildProject, type Project, type RecentItem } from './project.js';
import type { Capability, Change, ParseWarning } from './types.js';

const CHANGES = 'openspec/changes';
const ARCHIVE = 'openspec/changes/archive';
const SPECS = 'openspec/specs';
const MAX_SESSION_EVENTS = 50;

type Entry = { change: Change; warnings: ParseWarning[] };

/** What a changed path means for the store. */
export type PathImpact =
  | { kind: 'policy' }
  | { kind: 'decisions' }
  | { kind: 'change'; dir: string; archived: boolean }
  | { kind: 'all' }
  | { kind: 'none' };

/** Classify a repo-relative path (either slash style). */
export function classifyPath(relPath: string): PathImpact {
  const p = relPath.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
  if (p === POLICY_PATH) return { kind: 'policy' };
  if (p === DECISIONS_PATH) return { kind: 'decisions' };
  if (p === 'openspec' || p === CHANGES || p === ARCHIVE) return { kind: 'all' };
  // Merged specs are re-read whole. They are not per-change, and one edit can
  // add, rename or remove a capability, so there is no smaller unit to reload.
  if (p === SPECS || p.startsWith(SPECS + '/')) return { kind: 'all' };
  if (p.startsWith(ARCHIVE + '/')) {
    const folder = p.slice(ARCHIVE.length + 1).split('/')[0]!;
    return folder === '' ? { kind: 'all' } : folder.startsWith('.') ? { kind: 'none' } : { kind: 'change', dir: `${ARCHIVE}/${folder}`, archived: true };
  }
  if (p.startsWith(CHANGES + '/')) {
    const folder = p.slice(CHANGES.length + 1).split('/')[0]!;
    return folder === '' ? { kind: 'all' } : folder.startsWith('.') ? { kind: 'none' } : { kind: 'change', dir: `${CHANGES}/${folder}`, archived: false };
  }
  return { kind: 'none' };
}

/**
 * Keeps a project loaded and updates it incrementally when files change:
 * only the touched change folder, the policy, or the decisions file is re-read.
 * Built for long-lived hosts (VS Code extension, MCP server, watch mode).
 */
export class ProjectStore {
  /**
   * Resolved at construction and replaced by the canonical form on the first
   * successful load, so a store and `loadProject` report one spelling for one
   * folder. Read-only to hosts; only `load` sets it.
   */
  #root: string;
  private entries = new Map<string, Entry>();
  private repoWarnings: ParseWarning[] = [];
  /** Merged capabilities from the last full load; a specs edit forces one. */
  private capabilities: Capability[] = [];
  private policyResult?: PolicyResult;
  private decisions?: DecisionsState;
  private doneKeys = new Set<string>();
  private sessionEvents: RecentItem[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private current?: Project;
  private lastError?: Error;

  constructor(root: string) {
    this.#root = path.resolve(root);
  }

  get root(): string {
    return this.#root;
  }

  get project(): Project | undefined {
    return this.current;
  }

  get error(): Error | undefined {
    return this.lastError;
  }

  /** Full (re)load. */
  load(): Promise<Project | undefined> {
    return this.serial(async () => {
      // Checked on every load, not once in the constructor, which cannot be
      // async: a long-lived host keeps a store for a whole session, so the
      // folder may be renamed or replaced by a link while it is open.
      // Adopt the resolved form, so a store and `loadProject` report one
      // spelling for one folder: measured, a root under a junction otherwise
      // gives the host the link path from here and the real path from there.
      this.#root = await assertRealRoot(this.#root);
      const [repo, policyResult, decisions] = await Promise.all([loadRepo(this.root), loadPolicy(this.root), readDecisions(this.root)]);
      this.entries.clear();
      const perChange = new Map<string, ParseWarning[]>();
      this.repoWarnings = [];
      for (const w of repo.warnings) {
        const owner = repo.changes.find((x) => w.file === x.dir || w.file.startsWith(x.dir + '/'));
        if (!owner) this.repoWarnings.push(w);
        else (perChange.get(owner.dir) ?? perChange.set(owner.dir, []).get(owner.dir)!).push(w);
      }
      for (const c of repo.changes) this.entries.set(c.dir, { change: c, warnings: perChange.get(c.dir) ?? [] });
      this.capabilities = repo.capabilities;
      this.policyResult = policyResult;
      this.decisions = decisions;
      return this.rebuild(false);
    });
  }

  /** Apply one batch from a watcher: a full reload, or just the paths it names. */
  applyFlush(flush: { paths: Iterable<string>; full: boolean }): Promise<Project | undefined> {
    return flush.full ? this.load() : this.applyChanges(flush.paths);
  }

  /** Apply a batch of changed repo-relative paths. Unknown paths are ignored. */
  applyChanges(relPaths: Iterable<string>): Promise<Project | undefined> {
    const impacts = [...relPaths].map(classifyPath).filter((i) => i.kind !== 'none');
    if (!impacts.length) return Promise.resolve(this.current);
    // Repo-level warnings (e.g. "no openspec/ folder") only refresh on a full load.
    if (impacts.some((i) => i.kind === 'all') || !this.policyResult || !this.decisions || this.repoWarnings.length) return this.load();

    return this.serial(async () => {
      // Also checked here, not only on a full load: a per-file event reaches
      // `reloadChange` directly, so without this a folder swapped for a link
      // after a good load kept being read, serving planted plan text with no
      // error until something forced a full reload. Measured at well under a
      // tenth of a millisecond, against a flush that already reads files.
      await assertRealRoot(this.#root);
      const dirs = new Map<string, boolean>();
      let policy = false;
      let decisions = false;
      for (const i of impacts) {
        if (i.kind === 'policy') policy = true;
        else if (i.kind === 'decisions') decisions = true;
        else if (i.kind === 'change') dirs.set(i.dir, i.archived);
      }
      await Promise.all([
        policy ? loadPolicy(this.root).then((r) => (this.policyResult = r)) : undefined,
        decisions ? readDecisions(this.root).then((d) => (this.decisions = d)) : undefined,
        ...[...dirs].map(([dir, archived]) => this.reloadChange(dir, archived)),
      ]);
      return this.rebuild(true);
    });
  }

  private async reloadChange(dir: string, archived: boolean): Promise<void> {
    // `path.join`, deliberately, never `path.resolve`: `classifyPath` keeps the
    // first segment after `openspec/changes/` whatever it spells, so a path like
    // `openspec/changes/C:/evil` yields the folder name `C:`. Joined, that stays
    // `<root>\openspec\changes\C:` and simply fails to stat; resolved, the drive
    // letter would win and read `C:\openspec\changes`, outside the root.
    // Pinned by "a drive-letter folder name stays inside the root".
    const abs = path.join(this.root, ...dir.split('/'));
    const exists = await fs.lstat(abs).then((s) => s.isDirectory(), () => false);
    if (!exists) {
      this.entries.delete(dir);
      return;
    }
    const { change, warnings } = await loadChange(this.root, abs, archived);
    this.entries.set(dir, { change, warnings });
  }

  private rebuild(trackCompletions: boolean): Project | undefined {
    const changes = [...this.entries.values()]
      .map((e) => e.change)
      .sort((a, b) => Number(a.archived) - Number(b.archived) || a.dir.localeCompare(b.dir));
    const warnings = [...this.repoWarnings, ...[...this.entries.values()].flatMap((e) => e.warnings)];
    try {
      const project = buildProject({ repo: { root: this.root, changes, capabilities: this.capabilities, warnings }, policyResult: this.policyResult!, decisions: this.decisions! });
      this.trackCompletions(project, trackCompletions);
      project.recent = mergeRecent(this.sessionEvents, project.recent);
      this.current = project;
      this.lastError = undefined;
    } catch (e) {
      this.lastError = e as Error;
    }
    return this.current;
  }

  /**
   * Tasks that flipped to done since the last update become "completed" feed items (this session only).
   * A done task counts as already done if either its key (text) or its change#number was done before,
   * so editing the text of a ticked task does not look like a new completion.
   */
  private trackCompletions(project: Project, emit: boolean): void {
    const now = new Date().toISOString();
    const done = new Set<string>();
    for (const c of project.changes) {
      if (c.archived) continue;
      for (const t of c.tasks) {
        if (!t.done) continue;
        const ref = t.number ? `${c.id}#${t.number}` : undefined;
        done.add(t.key);
        if (ref) done.add(ref);
        if (emit && !this.doneKeys.has(t.key) && !(ref && this.doneKeys.has(ref))) {
          this.sessionEvents.unshift({ kind: 'completed', ts: now, changeId: c.id, taskKey: t.key, title: `${c.id}#${t.number || '?'} ${t.text}`, tier: t.routing.tier });
        }
      }
    }
    this.sessionEvents.length = Math.min(this.sessionEvents.length, MAX_SESSION_EVENTS);
    this.doneKeys = done;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }
}

function mergeRecent(session: RecentItem[], persisted: RecentItem[], limit = 50): RecentItem[] {
  return [...session, ...persisted].sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)).slice(0, limit);
}
