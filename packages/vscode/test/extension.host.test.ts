/**
 * Drives src/extension.ts against a hand-written `vscode` stand-in (real files in a temp dir,
 * recorded watchers/commands/messages). It cannot prove VS Code's own behaviour (for example which
 * `FileSystemError.code` the real host gives a missing file), only what the extension does with
 * the values it is handed.
 */
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const state = {
    folders: [] as { uri: { fsPath: string }; name: string; index: number }[],
    watchers: [] as { pattern: { base: unknown; pattern: string }; created: Array<(u: unknown) => unknown>; dispose: ReturnType<typeof vi.fn> }[],
    commands: new Map<string, (...a: unknown[]) => unknown>(),
    info: vi.fn(async (..._a: unknown[]): Promise<string | undefined> => undefined),
    error: vi.fn(async (..._a: unknown[]): Promise<string | undefined> => undefined),
    shown: vi.fn(async (..._a: unknown[]) => undefined),
    stats: 0,
    statOverride: undefined as undefined | ((p: string) => Promise<unknown>),
  };
  class FileSystemError extends Error {
    code: string;
    constructor(msg: string, code = 'Unknown') {
      super(msg);
      this.code = code;
    }
    static FileNotFound(m: string) {
      return new FileSystemError(m, 'FileNotFound');
    }
  }
  return { state, FileSystemError };
});

vi.mock('vscode', async () => {
  const fsp = await import('node:fs/promises');
  const nodePath = await import('node:path');
  const { state, FileSystemError } = h;
  // A catch-all stand-in for the parts of the vscode API the tests do not look at: any type is the point here.
  const stub = (): any => new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : stub()), apply: () => stub(), construct: () => stub() });
  const disposable = () => ({ dispose() {} });
  const base = {
    FileSystemError,
    FileType: { File: 1, Directory: 2 },
    StatusBarAlignment: { Left: 1 },
    RelativePattern: class {
      constructor(public base: unknown, public pattern: string) {}
    },
    Uri: {
      joinPath: (b: { fsPath: string }, ...p: string[]) => ({ fsPath: nodePath.join(b.fsPath, ...p) }),
    },
    EventEmitter: class {
      event = () => disposable();
      fire() {}
      dispose() {}
    },
    TreeItem: class {
      constructor(public label: string) {}
    },
    Disposable: { from: (...d: unknown[]) => ({ dispose() { d.forEach((x: any) => x?.dispose?.()); } }) },
    ThemeColor: class {},
    workspace: {
      get workspaceFolders() {
        return state.folders;
      },
      textDocuments: [],
      getConfiguration: () => ({ get: () => '' }),
      onDidOpenTextDocument: disposable,
      onDidChangeTextDocument: disposable,
      onDidCloseTextDocument: disposable,
      createFileSystemWatcher: (pattern: { base: unknown; pattern: string }) => {
        const w = { pattern, created: [] as Array<(u: unknown) => unknown>, dispose: vi.fn() };
        state.watchers.push(w);
        return { onDidCreate: (cb: (u: unknown) => unknown) => (w.created.push(cb), disposable()), onDidChange: disposable, onDidDelete: disposable, dispose: w.dispose };
      },
      fs: {
        async stat(uri: { fsPath: string }) {
          state.stats++;
          if (state.statOverride) return state.statOverride(uri.fsPath);
          try {
            const s = await fsp.stat(uri.fsPath);
            return { type: s.isDirectory() ? 2 : 1 };
          } catch {
            throw FileSystemError.FileNotFound(uri.fsPath);
          }
        },
      },
    },
    window: {
      createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
      createStatusBarItem: () => ({ show() {}, dispose() {} }),
      registerTreeDataProvider: disposable,
      showInformationMessage: state.info,
      showErrorMessage: state.error,
      showTextDocument: state.shown,
      visibleTextEditors: [],
    },
    languages: { createDiagnosticCollection: () => ({ set() {}, delete() {}, dispose() {} }), registerCodeLensProvider: disposable },
    commands: {
      registerCommand: (id: string, fn: (...a: unknown[]) => unknown) => (state.commands.set(id, fn), disposable()),
      executeCommand: async () => undefined,
    },
  };
  return new Proxy(base, { get: (t, k) => (k in t ? (t as any)[k] : k === 'then' ? undefined : stub()) });
});

import { activate } from '../src/extension.js';

const { state, FileSystemError } = h;
let root: string;
const ctx = () => ({ subscriptions: [] as { dispose(): unknown }[], extensionUri: { fsPath: root }, workspaceState: { get() {}, update: async () => {} } }) as any;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'specsquad-host-'));
  state.folders = [{ uri: { fsPath: root }, name: 'ws', index: 0 }];
  state.watchers = [];
  state.commands.clear();
  state.stats = 0;
  state.statOverride = undefined;
  state.info.mockReset().mockResolvedValue(undefined);
  state.error.mockReset().mockResolvedValue(undefined);
  state.shown.mockReset();
});
afterEach(() => rm(root, { recursive: true, force: true }));

const withOpenSpec = async () => {
  await mkdir(path.join(root, 'openspec', 'changes'), { recursive: true });
};
const exists = (p: string) => stat(p).then(() => true, () => false);

describe('bootstrap watchers (no openspec/ yet)', () => {
  it('watches openspec{,/**} per folder and does not start a session', async () => {
    await activate(ctx());
    expect(state.watchers.map((w) => w.pattern.pattern)).toEqual(['openspec{,/**}']);
    expect(state.watchers[0]!.dispose).not.toHaveBeenCalled();
  });

  it('starts once openspec/ appears, then disposes every bootstrap watcher and ignores later events', async () => {
    state.folders.push({ uri: { fsPath: root }, name: 'ws2', index: 1 });
    await activate(ctx());
    const boot = [...state.watchers];
    expect(boot).toHaveLength(2);
    await withOpenSpec();
    await boot[0]!.created[0]!({});
    expect(boot.every((w) => w.dispose.mock.calls.length === 1)).toBe(true);
    // the session's own watchers are new and not disposed
    const own = state.watchers.filter((w) => !boot.includes(w));
    expect(own.map((w) => w.pattern.pattern).sort()).toEqual(['.specsquad/*', 'openspec/changes/**']);
    expect(own.every((w) => w.dispose.mock.calls.length === 0)).toBe(true);
    // a stale event from the second folder's bootstrap watcher: early return, no new stat, no second session
    const stats = state.stats;
    const watchersBefore = state.watchers.length;
    await boot[1]!.created[0]!({});
    expect(state.stats).toBe(stats);
    expect(state.watchers.length).toBe(watchersBefore);
  });

  it('two create events in flight start one session', async () => {
    await activate(ctx());
    const w = state.watchers[0]!;
    await withOpenSpec();
    await Promise.all([w.created[0]!({}), w.created[0]!({}), w.created[0]!({})]);
    expect(state.watchers.filter((x) => x.pattern.pattern === 'openspec/changes/**')).toHaveLength(1);
  });

  it('create event before openspec/ exists keeps the watchers alive', async () => {
    await activate(ctx());
    const w = state.watchers[0]!;
    await w.created[0]!({});
    expect(w.dispose).not.toHaveBeenCalled();
    await withOpenSpec();
    await w.created[0]!({});
    expect(w.dispose).toHaveBeenCalledTimes(1);
  });

  it('disposing the extension context disposes bootstrap watchers that are still alive', async () => {
    const c = ctx();
    await activate(c);
    const w = state.watchers[0]!;
    c.subscriptions.forEach((s: { dispose(): unknown }) => s.dispose());
    expect(w.dispose).toHaveBeenCalled();
  });

  it('openspec/ present at activation: no bootstrap watchers at all', async () => {
    await withOpenSpec();
    await activate(ctx());
    expect(state.watchers.map((w) => w.pattern.pattern).sort()).toEqual(['.specsquad/*', 'openspec/changes/**']);
  });
});

describe('specsquad.openPolicy', () => {
  const run = async () => {
    await withOpenSpec();
    await activate(ctx());
    const policy = path.join(root, '.specsquad', 'routing.yaml');
    const stats0 = state.stats;
    state.statOverride = undefined;
    return { policy, stats0, call: () => state.commands.get('specsquad.openPolicy')!() };
  };

  it('missing file: offers defaults, writes them only on Create', async () => {
    const { policy, call } = await run();
    state.info.mockResolvedValueOnce('Cancel');
    await call();
    expect(state.info).toHaveBeenCalledTimes(1);
    expect(String(state.info.mock.calls[0]![0])).toContain('Create it from the default rules');
    expect(await exists(policy)).toBe(false);
    expect(state.shown).not.toHaveBeenCalled();

    state.info.mockClear().mockResolvedValueOnce('Create');
    await call();
    expect(await readFile(policy, 'utf8')).toContain('version: 1');
    expect(state.shown).toHaveBeenCalledTimes(1);
  });

  it('existing file: opens it without a prompt', async () => {
    const { policy, call } = await run();
    await mkdir(path.dirname(policy), { recursive: true });
    await writeFile(policy, 'x');
    await call();
    expect(state.info).not.toHaveBeenCalled();
    expect(state.shown).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['NoPermissions', new FileSystemError('denied', 'NoPermissions')],
    ['Unavailable', new FileSystemError('io', 'Unavailable')],
    ['plain Error', Object.assign(new Error('EACCES'), { code: 'EACCES' })],
    ['FileNotFound-like but not a FileSystemError', Object.assign(new Error('x'), { code: 'FileNotFound' })],
  ])('stat fails with %s: reports it, never offers or writes defaults', async (_n, err) => {
    const { policy, call } = await run();
    state.statOverride = async () => {
      throw err;
    };
    await call();
    expect(state.info).not.toHaveBeenCalled();
    expect(state.error).toHaveBeenCalledTimes(1);
    expect(String(state.error.mock.calls[0]![0])).toContain('could not open the routing rules');
    expect(String(state.error.mock.calls[0]![0])).not.toContain('denied');
    expect(await exists(policy)).toBe(false);
    expect(state.shown).not.toHaveBeenCalled();
  });

  it('a thrown non-Error value is reported, not crashed on', async () => {
    const { call } = await run();
    state.statOverride = async () => {
      throw 'boom';
    };
    await expect(call()).resolves.toBeUndefined();
    expect(state.error).toHaveBeenCalledTimes(1);
  });
});
