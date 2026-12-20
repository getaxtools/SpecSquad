/**
 * Drives src/extension.ts against a hand-written `vscode` stand-in (real files in a temp dir,
 * recorded watchers/commands/messages). It cannot prove VS Code's own behaviour (for example which
 * `FileSystemError.code` the real host gives a missing file), only what the extension does with
 * the values it is handed.
 */
import { mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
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
    /** The status bar item, so its text and tooltip can be asserted. */
    status: { text: '', tooltip: '' as unknown, backgroundColor: undefined as unknown },
    statOverride: undefined as undefined | ((p: string) => Promise<unknown>),
    /** What `inspect('rootPath')` reports, per settings level. */
    rootPath: {} as { globalValue?: string; workspaceValue?: string; workspaceFolderValue?: string },
    /** Folders `showOpenDialog` returns; [] or undefined means the user cancelled. */
    pick: undefined as undefined | string[],
    dialogs: [] as { message: string; options: unknown }[],
    configUpdates: [] as { key: string; value: unknown; target: unknown }[],
    configListeners: [] as Array<(e: { affectsConfiguration(s: string): boolean }) => unknown>,
    globalStore: new Map<string, unknown>(),
    globalUpdates: [] as { key: string; value: unknown }[],
    workspaceUpdates: [] as { key: string; value: unknown }[],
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
      file: (p: string) => ({ fsPath: p }),
    },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    env: { remoteName: undefined },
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
      getConfiguration: () => ({
        get: () => '',
        inspect: (key: string) => (key === 'rootPath' ? state.rootPath : undefined),
        update: async (key: string, value: unknown, target: unknown) => {
          state.configUpdates.push({ key, value, target });
          // Mirror what VS Code does, so a listener sees the new value.
          if (key === 'rootPath' && typeof value === 'string') state.rootPath = { globalValue: value };
        },
      }),
      onDidChangeConfiguration: (cb: (e: { affectsConfiguration(s: string): boolean }) => unknown) => {
        state.configListeners.push(cb);
        return disposable();
      },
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
      createStatusBarItem: () => Object.assign(state.status, { show() {}, dispose() {} }),
      registerTreeDataProvider: disposable,
      showInformationMessage: (message: string, ...rest: unknown[]) => {
        // Record modal dialogs separately: the confirmation must be modal, and a
        // modal's `detail` is plain text where a notification would render links.
        if (rest[0] && typeof rest[0] === 'object' && 'modal' in (rest[0] as object)) state.dialogs.push({ message, options: rest[0] });
        return state.info(message, ...rest);
      },
      showErrorMessage: state.error,
      showTextDocument: state.shown,
      showOpenDialog: async () => (state.pick ? state.pick.map((p) => ({ fsPath: p })) : undefined),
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
import { mkdtempReal } from '@test/tmp';

const { state, FileSystemError } = h;
let root: string;
const ctx = () =>
  ({
    subscriptions: [] as { dispose(): unknown }[],
    extensionUri: { fsPath: root },
    // Approvals must land in globalState; workspaceState records any write so a
    // test can prove nothing approval-shaped went to the per-workspace store.
    workspaceState: {
      get: (k: string) => undefined,
      update: async (k: string, v: unknown) => {
        state.workspaceUpdates.push({ key: k, value: v });
      },
    },
    globalState: {
      get: (k: string) => state.globalStore.get(k),
      update: async (k: string, v: unknown) => {
        state.globalStore.set(k, v);
        state.globalUpdates.push({ key: k, value: v });
      },
    },
  }) as any;

beforeEach(async () => {
  root = await mkdtempReal('specsquad-host-');
  state.folders = [{ uri: { fsPath: root }, name: 'ws', index: 0 }];
  state.watchers = [];
  state.commands.clear();
  state.stats = 0;
  state.statOverride = undefined;
  state.rootPath = {};
  state.pick = undefined;
  state.dialogs = [];
  state.configUpdates = [];
  state.configListeners = [];
  state.globalStore.clear();
  state.globalUpdates = [];
  state.workspaceUpdates = [];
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
    expect(own.map((w) => w.pattern.pattern).sort()).toEqual(['.specsquad/*', 'openspec/changes/**', 'openspec/specs/**']);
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
    expect(state.watchers.map((w) => w.pattern.pattern).sort()).toEqual(['.specsquad/*', 'openspec/changes/**', 'openspec/specs/**']);
  });
});

describe('the status bar names the plan folder', () => {
  // The board header shows the project name, which an OpenSpec config can set
  // to a product name, so without this the folder being read is nowhere on
  // screen and two windows on different repos are indistinguishable.
  it('shows the path for a folder inside the workspace, without calling it outside', async () => {
    await withOpenSpec();
    await activate(ctx());
    const tip = String(state.status.tooltip);
    expect(tip).toContain(root);
    expect(tip).toContain('Plan folder:');
    expect(tip).not.toContain('outside this workspace');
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

describe('a plan folder outside the workspace', () => {
  /** A second temp dir, outside the workspace folder, with a plan in it. */
  let outside: string;
  beforeEach(async () => {
    outside = await mkdtempReal('specsquad-plans-');
    await mkdir(path.join(outside, 'openspec', 'changes'), { recursive: true });
  });
  afterEach(() => rm(outside, { recursive: true, force: true }));

  const approved = () => state.globalStore.get('specsquad.approvedRoots') as string[] | undefined;
  const watched = () => state.watchers.map((w) => (w.pattern.base as { fsPath?: string } | undefined)?.fsPath).filter(Boolean);

  it('does not ask at activation, and does not load the folder until it is approved', async () => {
    state.rootPath = { globalValue: outside };
    await activate(ctx());
    // A modal here would interrupt every window the user opens, since the
    // extension now activates on startup rather than only on workspaceContains.
    expect(state.dialogs).toEqual([]);
    expect(watched()).not.toContain(outside);
    expect(approved()).toBeUndefined();
  });

  it('the picker asks, names the folder and what will be written, and loads it on Use This Folder', async () => {
    await activate(ctx());
    state.pick = [outside];
    state.info.mockResolvedValueOnce('Use This Folder');
    await state.commands.get('specsquad.openPlanFolder')!();

    expect(state.dialogs).toHaveLength(1);
    const { options } = state.dialogs[0]!;
    expect((options as { modal: boolean }).modal).toBe(true);
    const detail = (options as { detail: string }).detail;
    expect(detail).toContain(outside);
    expect(detail).toContain('.specsquad/');
    expect(detail).toContain('routing.yaml');
    // Says the folder has not been vouched for, however that is worded.
    expect(detail).toMatch(/trust/i);
    expect(watched()).toContain(outside);
  });

  it('cancelling the confirmation loads nothing and records no approval', async () => {
    await activate(ctx());
    state.pick = [outside];
    state.info.mockResolvedValueOnce(undefined); // dismissed
    await state.commands.get('specsquad.openPlanFolder')!();
    expect(state.dialogs).toHaveLength(1);
    expect(watched()).not.toContain(outside);
    expect(approved()).toBeUndefined();
    expect(await exists(path.join(outside, '.specsquad'))).toBe(false);
  });

  it('records the approval in globalState, never in workspaceState', async () => {
    await activate(ctx());
    state.pick = [outside];
    state.info.mockResolvedValueOnce('Use This Folder');
    await state.commands.get('specsquad.openPlanFolder')!();
    // globalState, so approving a folder once covers it from any workspace;
    // workspaceState would re-ask per repo and is also the wrong trust store.
    expect(approved()).toHaveLength(1);
    expect(state.workspaceUpdates).toEqual([]);
  });

  it('the status bar says the plan folder is outside the workspace', async () => {
    const c = ctx();
    state.pick = [outside];
    state.info.mockResolvedValueOnce('Use This Folder');
    await activate(c);
    await state.commands.get('specsquad.openPlanFolder')!();
    const tip = String(state.status.tooltip);
    expect(tip).toContain(outside);
    expect(tip).toContain('outside this workspace');
  });

  it('an approved folder loads at activation without asking again', async () => {
    const c = ctx();
    state.pick = [outside];
    state.info.mockResolvedValueOnce('Use This Folder');
    await activate(c);
    await state.commands.get('specsquad.openPlanFolder')!();
    expect(state.dialogs).toHaveLength(1);

    // Same globalState, fresh activation: the approval is remembered.
    state.dialogs = [];
    state.watchers = [];
    state.commands.clear();
    await activate(ctx());
    expect(state.dialogs).toEqual([]);
    expect(watched()).toContain(outside);
  });

  it('refuses a link picked as the plan folder, and approves nothing', async () => {
    const link = path.join(root, 'link-to-plans');
    try {
      await symlink(outside, link, 'junction');
    } catch {
      return; // no permission to make links on this machine
    }
    await activate(ctx());
    state.pick = [link];
    state.info.mockResolvedValueOnce('Use This Folder');
    await state.commands.get('specsquad.openPlanFolder')!();
    // A link at the chosen folder is what would redirect every write out of the
    // folder the user confirmed, so it is refused rather than resolved: there is
    // nothing to approve, and the modal never appears.
    expect(state.dialogs).toEqual([]);
    expect(approved()).toBeUndefined();
    expect(watched()).not.toContain(link);
  });

  it('a folder reached through a linked parent is used, under its real path', async () => {
    const link = path.join(root, 'link-to-plans');
    try {
      await symlink(outside, link, 'junction');
    } catch {
      return;
    }
    const inner = path.join(link, 'nested');
    await mkdir(path.join(outside, 'nested', 'openspec', 'changes'), { recursive: true });
    await activate(ctx());
    state.pick = [inner];
    state.info.mockResolvedValueOnce('Use This Folder');
    await state.commands.get('specsquad.openPlanFolder')!();
    // Linked ancestors are ordinary (Windows ships junctions in every user
    // profile), so the folder is accepted — but recorded and watched under the
    // real path, so approving it cannot be undone by retargeting the link.
    const real = await realpath(path.join(outside, 'nested'));
    expect(approved()).toEqual([process.platform === 'win32' ? real.toLowerCase() : real]);
    expect(watched()).toContain(real);
    // And it is still treated as outside the workspace, even though the path as
    // picked sits under the workspace folder: the junction is what makes the
    // difference, so the confirmation is asked for rather than skipped.
    expect(state.dialogs).toHaveLength(1);
    expect((state.dialogs[0]!.options as { detail: string }).detail).toContain(real);
  });

  it('the setting wins over a workspace that has its own openspec/', async () => {
    await mkdir(path.join(root, 'openspec', 'changes'), { recursive: true });
    const c = ctx();
    await state.globalStore.set('specsquad.approvedRoots', [process.platform === 'win32' ? (await realpath(outside)).toLowerCase() : await realpath(outside)]);
    state.rootPath = { globalValue: outside };
    await activate(c);
    // Chosen explicitly, so it wins; the board shows the full path for this case.
    expect(watched()).toContain(await realpath(outside));
    expect(watched()).not.toContain(root);
  });

  it('ignores a rootPath that only a workspace set', async () => {
    await mkdir(path.join(root, 'openspec', 'changes'), { recursive: true });
    // `machine` scope already stops this, but the value is read from
    // `globalValue` so a workspace-level key is ignored even if one appears.
    state.rootPath = { workspaceValue: outside, workspaceFolderValue: outside };
    await activate(ctx());
    expect(watched()).toContain(root);
    expect(watched()).not.toContain(outside);
    expect(state.dialogs).toEqual([]);
  });

  it.each([
    ['a UNC path', '\\\\server\\share\\plans'],
    ['an extended-length path', '\\\\?\\C:\\plans'],
    ['a device path', '\\\\.\\pipe\\plans'],
    ['a relative path', 'plans'],
  ])('refuses %s: no prompt, nothing watched there, and the workspace scan still runs', async (_n, bad) => {
    state.rootPath = { globalValue: bad };
    await activate(ctx());
    expect(state.dialogs).toEqual([]);
    expect(watched()).not.toContain(bad);
    // A bad setting must not disable SpecSquad for the folder that is open: the
    // bootstrap watcher is still armed, so a plan appearing here is picked up.
    expect(state.watchers.map((w) => w.pattern.pattern)).toEqual(['openspec{,/**}']);
  });

  it('refuses a folder whose name contains hidden characters', async () => {
    // A right-to-left override makes a path render as a folder other than the
    // one that would be used, so it must never reach the confirmation.
    const sneaky = path.join(outside, '\u202Esslc\u202Dplans');
    await mkdir(sneaky, { recursive: true }).catch(() => undefined);
    if (!(await exists(sneaky))) return; // the filesystem refused the name
    await activate(ctx());
    state.pick = [sneaky];
    await state.commands.get('specsquad.openPlanFolder')!();
    expect(state.dialogs).toEqual([]);
    expect(state.error).toHaveBeenCalled();
    // The path itself stays out of the notification, which renders links.
    expect(String(state.error.mock.calls[0]![0])).not.toContain(sneaky);
  });

  it('still loads a workspace folder whose own name has a hidden character', async () => {
    // The hidden-character rule guards the confirmation, which shows a full
    // path. A folder already open in the workspace is shown by name and was
    // chosen by opening it, so refusing it would silently stop SpecSquad working
    // in a repo that had been fine.
    const odd = path.join(root, `plans${String.fromCodePoint(0x200b)}x`);
    try {
      await mkdir(path.join(odd, 'openspec', 'changes'), { recursive: true });
    } catch {
      return; // the filesystem refused the name
    }
    state.folders = [{ uri: { fsPath: odd }, name: 'ws', index: 0 }];
    await activate(ctx());
    expect(watched()).toContain(odd);
    expect(state.error).not.toHaveBeenCalled();
  });

  it('switching plan folders disposes the previous session', async () => {
    const second = await mkdtempReal('specsquad-plans2-');
    try {
      await mkdir(path.join(second, 'openspec', 'changes'), { recursive: true });
      await activate(ctx());
      state.pick = [outside];
      state.info.mockResolvedValueOnce('Use This Folder');
      await state.commands.get('specsquad.openPlanFolder')!();
      const first = state.watchers.filter((w) => (w.pattern.base as { fsPath?: string }).fsPath === outside);
      expect(first.length).toBeGreaterThan(0);

      state.pick = [second];
      state.info.mockResolvedValueOnce('Use This Folder');
      await state.commands.get('specsquad.openPlanFolder')!();
      // Watchers used to go on context.subscriptions, which only drains at
      // deactivate, so each switch leaked one that kept reporting the old root.
      expect(first.every((w) => w.dispose.mock.calls.length === 1)).toBe(true);
    } finally {
      await rm(second, { recursive: true, force: true });
    }
  });

  it('re-picking the folder already open does not restart the session', async () => {
    await activate(ctx());
    state.pick = [outside];
    state.info.mockResolvedValueOnce('Use This Folder');
    await state.commands.get('specsquad.openPlanFolder')!();
    const live = state.watchers.filter((w) => (w.pattern.base as { fsPath?: string }).fsPath === outside);

    state.pick = [outside];
    await state.commands.get('specsquad.openPlanFolder')!();
    expect(live.every((w) => w.dispose.mock.calls.length === 0)).toBe(true);
  });

  it('saves the picked folder to global settings so it survives a reload', async () => {
    await activate(ctx());
    state.pick = [outside];
    state.info.mockResolvedValueOnce('Use This Folder');
    await state.commands.get('specsquad.openPlanFolder')!();
    expect(state.configUpdates).toEqual([{ key: 'rootPath', value: outside, target: 1 }]);
  });

  it('does not save the setting when the confirmation is cancelled', async () => {
    await activate(ctx());
    state.pick = [outside];
    state.info.mockResolvedValueOnce(undefined); // dismissed the modal
    await state.commands.get('specsquad.openPlanFolder')!();
    // Saving first would leave the setting naming a folder the user declined,
    // and a non-blank setting beats the workspace scan — so SpecSquad would
    // quietly stop finding the plan in the open repo until it was cleared.
    expect(state.configUpdates).toEqual([]);
  });

  it('does not save the setting when the folder is refused', async () => {
    state.pick = ['\\\\server\\share\\plans'];
    await activate(ctx());
    await state.commands.get('specsquad.openPlanFolder')!();
    expect(state.configUpdates).toEqual([]);
  });

  it('a cancelled picker changes nothing', async () => {
    await activate(ctx());
    state.pick = undefined;
    await state.commands.get('specsquad.openPlanFolder')!();
    expect(state.configUpdates).toEqual([]);
    expect(state.dialogs).toEqual([]);
  });
});
