import * as vscode from 'vscode';
import path from 'node:path';
import { Batcher, ProjectStore, appendDecision, assertRealRoot, cleanName, hasInvisibleChars, planAgents, loadPolicy, safeWriteFile, DEFAULT_POLICY_YAML, DECISIONS_PATH, POLICY_PATH, PolicyError, UnsafePathError } from '@specsquad/core';
import { chooseRoot, isInWorkspace, pathKey, type RootChoice } from './rootChoice.js';
import { toBoardModel, type BoardModel } from './model.js';
import { BoardPanel, type BoardHost } from './board.js';
import { VOCABULARIES } from './vocabulary.js';
import type { DashboardAction } from './messages.js';
import { NextUpProvider, RecentProvider } from './trees.js';
import { registerPolicyEditor, showUsageReport } from './policyEditor.js';

const WALKTHROUGH = 'getaxtools.specsquad-vscode#specsquad.start';

/**
 * What exists once a folder with openspec/ is loaded.
 *
 * The folder is a path, not a `vscode.WorkspaceFolder`: a plan folder chosen
 * with `specsquad.rootPath` has no `WorkspaceFolder` to hold, and a path is
 * what core's readers and writers take anyway. `vscode.Uri.file(root)` is
 * derived where the API needs a `Uri`.
 */
interface Session {
  /**
   * Canonical: replaced with `store.root` after the first successful load, so
   * the folder named in the UI, watched, and written to is the one being read.
   * A chosen path makes odd spellings far likelier, which is what prompted this.
   */
  root: string;
  /** For the UI, which showed the workspace folder's name before. */
  name: string;
  store: ProjectStore;
  model: BoardModel;
  /** True when the plan is not in an open workspace folder, so the UI says where it is. */
  external: boolean;
  reload(): Promise<void>;
  showDryRun(): Promise<void>;
  /**
   * Tears down this session's watchers, batcher and policy editor. Switching
   * plan folders has to dispose the old one: these used to go on
   * `context.subscriptions`, which only drains at deactivate, so each switch
   * would leak a watcher that kept feeding paths relative to the old root.
   */
  dispose(): void;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('SpecSquad');
  context.subscriptions.push(output);

  /**
   * Notifications render markdown links (including command: URIs), so repo-derived
   * text never goes into them: fixed text there, details in the output channel.
   */
  const reportError = async (summary: string, e: Error) => {
    output.appendLine(`[${new Date().toLocaleTimeString()}] ${summary}:\n${e.message}`);
    const pick = await vscode.window.showErrorMessage(`SpecSquad: ${summary}. See the SpecSquad output for details.`, 'Show output');
    if (pick) output.show(true);
  };

  const nextUp = new NextUpProvider();
  const recent = new RecentProvider();
  const status = vscode.window.createStatusBarItem('specsquad.status', vscode.StatusBarAlignment.Left, 50);
  status.name = 'SpecSquad';
  status.command = 'specsquad.openBoard';

  let session: Session | undefined;

  const publish = () => {
    if (!session) return;
    const { store } = session;
    session.model = toBoardModel(store.project, store.error, { expanded: new Set(), vocabulary: settingVocabulary() });
    nextUp.update(store.project);
    recent.update(store.project);
    BoardPanel.current?.update();
    renderStatus(status, session.model, store.error, session.root, session.external);
    if (store.error) output.appendLine(`[${new Date().toLocaleTimeString()}] ${store.error.message}`);
  };

  const start = async (choice: RootChoice, external: boolean) => {
    if (session) return;
    const root = choice.root;
    const own: vscode.Disposable[] = [];
    const store = new ProjectStore(root);
    const policy = registerPolicyEditor(root, store, output);
    const reload = async () => {
      try {
        await store.load();
        // Adopt the canonical spelling the store resolved, so the policy path,
        // the agent files and the task links all name the folder being read.
        if (session) session.root = store.root;
      } catch (e) {
        output.appendLine(`load failed: ${(e as Error).message}`);
      }
      publish();
    };
    session = {
      root,
      name: path.basename(root) || root,
      store,
      model: toBoardModel(undefined),
      external,
      reload,
      showDryRun: policy.showDryRun,
      dispose: () => {
        for (const d of own.splice(0)) d.dispose();
      },
    };

    // Batch file events: re-read only touched change folders / policy / decisions.
    // The batching policy (idle delay, the deadline that keeps a busy tree from
    // starving the flush, the cap that falls back to a full reload) is core's,
    // shared with the CLI's watch command.
    const batcher = new Batcher(async (f) => {
      try {
        await store.applyFlush(f);
      } catch (e) {
        output.appendLine(`update failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      publish();
    });
    const onFs = (uri: vscode.Uri) => {
      // `root` here is the watcher's own base, which is already canonical and so
      // the same string as `session.root` (both come from `assertRealRoot`, and
      // resolving an already-resolved path changes nothing). Using it rather than
      // reading `session.root` keeps this independent of the session for a
      // watcher that outlives one. The result is only ever a change-folder name
      // for `classifyPath`: it is never used to read or write a file.
      batcher.add(path.relative(root, uri.fsPath).split(path.sep).join('/'));
    };
    // A `Uri` base, not a `WorkspaceFolder`: VS Code watches any path given one
    // (since 1.64, well under this extension's ^1.100.0 engine), while a plain
    // string glob is documented not to add folders outside the workspace.
    const base = vscode.Uri.file(root);
    for (const glob of ['openspec/changes/**', 'openspec/specs/**', '.specsquad/*']) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, glob));
      w.onDidCreate(onFs);
      w.onDidChange(onFs);
      w.onDidDelete(onFs);
      own.push(w);
    }
    own.push(policy.disposable, { dispose: () => batcher.stop() });
    await vscode.commands.executeCommand('setContext', 'specsquad.active', true);
    status.show();
    await reload();
  };

  /**
   * Check the folder on disk and, for one outside the workspace, get the user's
   * agreement before anything reads or writes it.
   *
   * Opening a workspace is itself the user pointing VS Code at a folder, and
   * `capabilities.untrustedWorkspaces.supported` is false in package.json, so
   * the extension does not run at all in an untrusted one: a plan inside the
   * workspace needs no second question. A folder named by the setting never went
   * through that gate, so this modal is SpecSquad's own, and it is the only
   * thing between a path in a settings file and a `.specsquad/` created on disk.
   */
  const approve = async (choice: RootChoice, ask: boolean): Promise<{ root: string; external: boolean } | undefined> => {
    let real: string;
    try {
      // Before the store, the policy editor and the watchers: all three take the
      // root, and the canonical spelling is the one they should all be given.
      real = await assertRealRoot(choice.root);
    } catch (e) {
      if (e instanceof UnsafePathError) {
        // The path itself never goes in the notification: it comes from a
        // settings file, which a repo may be able to reach, and notifications
        // render markdown links including `command:` URIs.
        if (ask) await reportError('cannot use that plan folder', e);
        else output.appendLine(`plan folder not used: ${e.message}`);
        return undefined;
      }
      throw e;
    }
    // Checked on the resolved path, not the one given: a junction inside the
    // workspace points anywhere on disk while comparing as inside it, so the
    // folder that most needs the question would be the one that skips it.
    const external = !isInWorkspace(real, (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath));
    // A folder already open in the workspace is shown by name, never as a full
    // path, and the user chose it by opening it — so an odd character in its
    // name is their business. Refusing it here would silently stop SpecSquad
    // working in a repo that had been fine, with only an output-channel line.
    if (!external) return { root: real, external };
    // Beyond this point the path gets displayed and confirmed, so it must render
    // as itself: `C:\plans\<RLO>dm.txt\specs` reads as a different folder, and
    // agreeing to a folder other than the one used is exactly what the modal is
    // meant to prevent. `assertSafeRoot` refuses control characters but allows
    // these — verified for U+202E, U+200B, U+00AD and U+FEFF.
    if (hasInvisibleChars(real)) {
      const why = new Error(`refusing a path that would display differently from its real name: ${JSON.stringify(real)}`);
      if (ask) await reportError('that plan folder\u2019s name contains hidden characters', why);
      else output.appendLine(`plan folder not used: ${why.message}`);
      return undefined;
    }
    if (approvedRoots(context).includes(pathKey(real))) return { root: real, external };
    // Never asked at startup: the extension now activates in every window
    // (`onStartupFinished`, so a chosen folder loads without the user clicking
    // first), and a modal on activation would interrupt windows that have
    // nothing to do with SpecSquad. An unapproved folder stays unopened until
    // the user asks for it, through the command or the Next up view's welcome.
    if (!ask) return undefined;

    // Modal: `detail` is plain text, so the path cannot become a link here.
    const pick = await vscode.window.showInformationMessage(
      'SpecSquad: use this folder as your plan folder?',
      {
        modal: true,
        detail: `${real}\n\nSpecSquad will read the openspec/ plan in this folder, and its .specsquad/routing.yaml, which decides the model and effort for each task. It will create .specsquad/ there to save your overrides.\n\nThis folder is not open in this window, so VS Code has not checked that you trust it. Use it only if you do.`,
      },
      'Use This Folder',
    );
    if (pick !== 'Use This Folder') return undefined;
    await rememberApproval(context, pathKey(real));
    return { root: real, external };
  };

  /**
   * Serialises `open`. The checks before a session exists are async (a stat of
   * `openspec/`, `assertRealRoot`, sometimes a modal), so without this three
   * watcher events arriving together each get past `if (session)` and start a
   * session apiece, leaking two sets of watchers. Chaining rather than dropping
   * the later calls: the last caller usually knows the newest setting.
   */
  let opening: Promise<void> = Promise.resolve();

  /**
   * Work out which folder to use and start on it. Call with no argument to
   * resolve from the setting and the workspace; call with a path for the picker.
   *
   * Never rejects. Its callers are an event handler and activation, where a
   * rejection would be unhandled and silent: measured, `assertRealRoot` throws
   * EPERM rather than `UnsafePathError` for a path such as
   * `C:\System Volume Information`, which a user could pick by accident.
   */
  const open = (chosen?: string, ask = chosen !== undefined): Promise<boolean> => {
    const run = async () => {
      try {
        return await openNow(chosen, ask);
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        if (ask) await reportError('could not open that plan folder', err);
        else output.appendLine(`plan folder not used: ${err.message}`);
        return false;
      }
    };
    const next = opening.then(run, run);
    // `opening` only sequences the calls; the answer goes to this caller alone.
    opening = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  /** True when a session is now loaded on the requested folder. */
  const openNow = async (chosen?: string, ask = chosen !== undefined): Promise<boolean> => {
    // The scan is skipped when a pin decides it anyway, so activation in a
    // window that has one does not stat every workspace folder for nothing.
    const pinned = chosen ?? pinnedRoot(context);
    const choice = chooseRoot({
      pinned,
      setting: settingRoot(),
      openSpecFolder: pinned ? undefined : (await findOpenSpecFolder())?.uri.fsPath,
    });
    if (!choice) return false;
    if ('error' in choice) {
      // Silent at startup: a stale setting in a window the user opened for
      // something else should not raise an error notification there.
      if (ask) await reportError('cannot use that plan folder', new Error(choice.error));
      else output.appendLine(`plan folder not used: ${choice.error}${pinned ? '. Run "SpecSquad: Use This Workspace\u2019s Plan" to clear it.' : ''}`);
      return false;
    }
    const ok = await approve(choice, ask);
    if (!ok) return false;
    // Already on this folder: queued duplicates (several watcher events, or a
    // setting change that resolves to the folder already open) must not tear a
    // working session down and build it again. Compared after `approve`, so a
    // link and its target count as one folder rather than restarting the session.
    // Already loaded, so the caller's folder is open: true, not false.
    if (session && pathKey(session.root) === pathKey(ok.root)) return true;
    session?.dispose();
    session = undefined;
    await start({ ...choice, root: ok.root }, ok.external);
    return session !== undefined;
  };

  /** Commands other than the dashboard need a loaded plan; say so instead of failing silently. */
  const withSession = (run: (s: Session) => unknown) => async () => {
    if (session) return run(session);
    const pick = await vscode.window.showInformationMessage('SpecSquad needs a folder with an openspec/ directory.', 'Open Plan Folder', 'Open Dashboard', 'Get Started');
    if (pick === 'Open Plan Folder') await vscode.commands.executeCommand('specsquad.openPlanFolder');
    if (pick === 'Open Dashboard') openDashboard();
    if (pick === 'Get Started') getStarted();
  };

  const getStarted = () => vscode.commands.executeCommand('workbench.action.openWalkthrough', WALKTHROUGH, false);

  /**
   * Show the walkthrough the first time SpecSquad runs on this machine.
   *
   * Once, and never again: the flag goes to `globalState` before the
   * walkthrough opens, so a failure to open does not arm it for every later
   * window. `globalState` is per machine and a repo cannot write it, so cloning
   * a project cannot make this appear again.
   *
   * It does not open over a workspace that already has a plan: someone whose
   * folder SpecSquad can already read gets the board, not an explainer.
   */
  const showWalkthroughOnce = async (): Promise<void> => {
    if (context.globalState.get<boolean>(WALKTHROUGH_SHOWN_KEY)) return;
    await context.globalState.update(WALKTHROUGH_SHOWN_KEY, true);
    try {
      await getStarted();
    } catch {
      // A walkthrough that will not open is not worth an error popup on a
      // first run; the command stays in the palette.
    }
  };

  const actions: Record<DashboardAction, () => unknown> = {
    routingRules: () => vscode.commands.executeCommand('specsquad.openPolicy'),
    setUpAgents: () => vscode.commands.executeCommand('specsquad.generateAgents'),
    usage: () => vscode.commands.executeCommand('specsquad.showReport'),
    openFolder: () => vscode.commands.executeCommand('workbench.action.files.openFolder'),
    getStarted,
  };

  const host: BoardHost = {
    root: () => session?.root,
    projectName: () => session?.name ?? vscode.workspace.workspaceFolders?.[0]?.name ?? '',
    /** Full path only for a plan outside the workspace, where the name alone would mislead. */
    externalRoot: () => (session?.external ? session.root : undefined),
    vocabulary: () => settingVocabulary(),
    project: () => session?.store.project,
    error: () => session?.store.error,
    refresh: async () => session?.reload(),
    runAction: async (id) => {
      await actions[id]();
    },
    setOverride: async (taskKey, changeId, tier) => {
      if (!session) return;
      try {
        const by = userName();
        await appendDecision(session.root, tier ? { by, kind: 'override', taskKey, changeId, tier } : { by, kind: 'clear', taskKey, changeId });
        await session.store.applyChanges([DECISIONS_PATH]);
      } catch (e) {
        await reportError('could not save the override', e as Error);
      }
      publish();
    },
  };
  /**
   * Ask once which words the board should use, then never again.
   *
   * Asked when a board is first opened, not at activation: `onStartupFinished`
   * loads this extension in every window, and a question there would interrupt
   * windows that have nothing to do with SpecSquad. Dismissing counts as asked,
   * so a user who ignores it keeps OpenSpec's own words and is left alone.
   *
   * The flag is in `globalState`, which a repo cannot write; the answer itself
   * goes to the setting, so it is visible and changeable like any other.
   */
  const askVocabularyOnce = async (): Promise<void> => {
    if (context.globalState.get<boolean>(VOCAB_ASKED_KEY)) return;
    await context.globalState.update(VOCAB_ASKED_KEY, true);
    const picked = await vscode.window.showInformationMessage(
      'SpecSquad can name a plan in words you already use. Which fits you best?',
      ...VOCABULARIES.map((v) => v.label),
    );
    const match = VOCABULARIES.find((v) => v.label === picked);
    if (!match) return; // dismissed: OpenSpec's own words, and no second ask
    try {
      await vscode.workspace.getConfiguration('specsquad').update('vocabulary', match.id, vscode.ConfigurationTarget.Global);
    } catch (e) {
      await reportError('could not save the vocabulary', e instanceof Error ? e : new Error(String(e)));
    }
  };

  const openDashboard = () => {
    BoardPanel.show(context.extensionUri, host);
    void askVocabularyOnce();
  };

  context.subscriptions.push(
    status,
    vscode.window.registerTreeDataProvider('specsquad.next', nextUp),
    vscode.window.registerTreeDataProvider('specsquad.recent', recent),
    vscode.commands.registerCommand('specsquad.openBoard', openDashboard),
    vscode.commands.registerCommand('specsquad.getStarted', getStarted),
    vscode.commands.registerCommand('specsquad.openPlanFolder', async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: 'Use This Folder',
        title: 'Select a folder containing an openspec/ directory',
      });
      const chosen = picked?.[0]?.fsPath;
      if (!chosen) return;
      // Saved only once the folder actually loaded, so cancelling the
      // confirmation leaves the pin alone. Saving first would point it at a
      // folder the user had just declined, and because a pin beats the
      // workspace scan, that would quietly stop SpecSquad finding the plan in
      // the open repo until the pin was found and cleared by hand.
      //
      // `workspaceState`, not the `specsquad.rootPath` setting: that setting is
      // per machine, so writing it here moved every other window onto this
      // folder, including windows showing a repo with its own openspec/. The
      // pin belongs to the window whose user picked it.
      if (await open(chosen)) await context.workspaceState.update(PINNED_KEY, chosen);
    }),
    vscode.commands.registerCommand('specsquad.useWorkspacePlan', async () => {
      // Drops this window's pin so it goes back to its own openspec/, or to the
      // setting. Without this a window pinned by mistake had no way back except
      // editing stored state, since a pin beats the workspace scan.
      if (!pinnedRoot(context)) {
        return vscode.window.showInformationMessage('SpecSquad: this window already uses the plan in its own folders.');
      }
      await context.workspaceState.update(PINNED_KEY, undefined);
      session?.dispose();
      session = undefined;
      await vscode.commands.executeCommand('setContext', 'specsquad.active', false);
      if (!(await open(undefined, true))) {
        status.hide();
        // Cleared directly, not through `publish()`, which returns early with no
        // session: otherwise the views would go on listing the unpinned folder's
        // changes and task refs after the user had asked to stop showing them.
        nextUp.update(undefined);
        recent.update(undefined);
        vscode.window.showInformationMessage('SpecSquad: no openspec/ plan in this window\u2019s folders.');
      }
      BoardPanel.current?.update();
    }),
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (e.affectsConfiguration('specsquad.vocabulary')) {
        // Only the words change, so republish what is already loaded rather
        // than re-reading the plan.
        publish();
        BoardPanel.current?.update();
      }
      if (!e.affectsConfiguration('specsquad.rootPath')) return;
      // Editing the setting is the user asking for that folder, so this may put
      // the confirmation up; activation may not.
      await open(undefined, true);
    }),
    vscode.commands.registerCommand('specsquad.refresh', withSession((s) => s.reload())),
    vscode.commands.registerCommand('specsquad.showDryRun', withSession((s) => s.showDryRun())),
    vscode.commands.registerCommand('specsquad.showReport', () => showUsageReport()),
    vscode.commands.registerCommand(
      'specsquad.copyNext',
      withSession(async (s) => {
        if (!s.model.next) return vscode.window.showInformationMessage('SpecSquad: nothing is ready to run.');
        await vscode.env.clipboard.writeText(s.model.next.ref);
        vscode.window.setStatusBarMessage(`Copied ${s.model.next.ref}`, 2000);
      }),
    ),
    vscode.commands.registerCommand(
      'specsquad.openPolicy',
      withSession(async (s) => {
        const uri = vscode.Uri.joinPath(vscode.Uri.file(s.root), ...POLICY_PATH.split('/'));
        try {
          await vscode.workspace.fs.stat(uri);
        } catch (e) {
          // Only a missing file offers the defaults; any other error (permissions, I/O) is reported.
          if (!(e instanceof vscode.FileSystemError && e.code === 'FileNotFound')) {
            return reportError('could not open the routing rules', e instanceof Error ? e : new Error(String(e)));
          }
          const pick = await vscode.window.showInformationMessage(`No ${POLICY_PATH} yet. Create it from the default rules?`, 'Create', 'Cancel');
          if (pick !== 'Create') return;
          await safeWriteFile(s.root, POLICY_PATH, DEFAULT_POLICY_YAML);
        }
        await vscode.window.showTextDocument(uri);
      }),
    ),
    vscode.commands.registerCommand(
      'specsquad.generateAgents',
      withSession(async (s) => {
        const r = await loadPolicy(s.root);
        if (!r.policy) return reportError('the routing rules are invalid', new PolicyError(r.issues));
        // SpecSquad does not save agent files itself: it opens them as unsaved editors and the user saves them.
        try {
          const plan = await planAgents(s.root, r.policy);
          if (!plan.changed.length && !plan.stale.length) return vscode.window.showInformationMessage('SpecSquad: the agent files are up to date.');
          for (const f of plan.changed) {
            const target = vscode.Uri.joinPath(vscode.Uri.file(s.root), ...f.relPath.split('/'));
            const doc = await vscode.workspace.openTextDocument(f.exists ? target : target.with({ scheme: 'untitled' }));
            const edit = new vscode.WorkspaceEdit();
            edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), f.content);
            await vscode.workspace.applyEdit(edit);
            await vscode.window.showTextDocument(doc, { preview: false });
          }
          const lines = [];
          if (plan.changed.length) lines.push(`Opened ${plan.changed.length} agent file(s) with their new content. Review them, then save (File > Save All) to add them to the project. Nothing is saved until you do.`);
          if (plan.stale.length) lines.push(`No tier uses these any more; delete them if you like: ${plan.stale.join(', ')}`);
          vscode.window.showInformationMessage(`SpecSquad: ${lines.join(' ')}`);
        } catch (e) {
          reportError('could not prepare the agent files', e as Error);
        }
      }),
    ),
    vscode.commands.registerCommand('specsquad.openTask', async (relFile: unknown, line: unknown) => {
      // Callable by anyone (command URIs, other extensions): only open tasks.md of a change the store knows.
      if (!session || typeof relFile !== 'string') return;
      const change = session.store.project?.changes.find((c) => `${c.dir}/tasks.md` === relFile && c.total > 0);
      if (!change) return;
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(vscode.Uri.file(session.root), ...change.dir.split('/'), 'tasks.md'));
      const ln = typeof line === 'number' && Number.isInteger(line) && line > 0 && line <= 1_000_000 ? line - 1 : 0;
      await vscode.window.showTextDocument(doc, { selection: new vscode.Range(ln, 0, ln, 0) });
    }),
  );

  context.subscriptions.push({ dispose: () => session?.dispose() });

  await open();
  if (session) return;

  // Nothing to show yet: this is the moment a first-time user has no plan and
  // no board, so the walkthrough is the only thing that explains what to do.
  void showWalkthroughOnce();

  // No plan yet: start as soon as an openspec/ folder appears in the workspace,
  // then drop these watchers so later file events do not re-check every folder.
  const bootWatchers: vscode.FileSystemWatcher[] = [];
  const onCreate = async () => {
    if (session) return;
    await open();
    if (!session) return;
    for (const w of bootWatchers.splice(0)) w.dispose();
    BoardPanel.current?.update();
  };
  for (const f of vscode.workspace.workspaceFolders ?? []) {
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(f, 'openspec{,/**}'));
    w.onDidCreate(onCreate);
    bootWatchers.push(w);
  }
  context.subscriptions.push({ dispose: () => bootWatchers.splice(0).forEach((w) => w.dispose()) });
}

export function deactivate(): void {}

/**
 * The words the board uses. Read on every build rather than cached, so changing
 * the setting shows at the next publish without a reload.
 *
 * Plain `get`, unlike `rootPath`: a vocabulary is a display preference with no
 * reach outside the board, so a workspace suggesting one for its contributors
 * is helpful rather than something to defend against.
 */
const settingVocabulary = (): string | undefined => vscode.workspace.getConfiguration('specsquad').get<string>('vocabulary');

const APPROVED_KEY = 'specsquad.approvedRoots';
/**
 * The plan folder this window was pointed at, in `workspaceState`.
 *
 * Per window, unlike `specsquad.rootPath`, which is per machine: picking a
 * folder in one window must not move the others, which is what a global write
 * did. A window with no pin falls back to its own `openspec/`, then to the
 * setting.
 */
const PINNED_KEY = 'specsquad.pinnedRoot';
/** Set once the vocabulary question has been put, answered or not. */
const VOCAB_ASKED_KEY = 'specsquad.vocabularyAsked';
const WALKTHROUGH_SHOWN_KEY = 'specsquad.walkthroughShown';
/** Enough for anyone's plan folders, and bounded so the key cannot grow without end. */
const MAX_APPROVED = 50;

/**
 * Approvals live in `globalState`, keyed by the canonical path.
 *
 * Not `workspaceState`: that is per workspace, so a folder approved while one
 * repo was open would be approved again from another, which is the opposite of
 * what the question asked. Not a file in either repo, which a repo could write
 * to approve itself. The canonical path is the key because that is the folder
 * that gets read and written â€” approving a link's name would let the link be
 * retargeted afterwards.
 */
const approvedRoots = (context: vscode.ExtensionContext): string[] => {
  const raw = context.globalState.get<unknown>(APPROVED_KEY);
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
};

async function rememberApproval(context: vscode.ExtensionContext, key: string): Promise<void> {
  const next = [key, ...approvedRoots(context).filter((k) => k !== key)].slice(0, MAX_APPROVED);
  await context.globalState.update(APPROVED_KEY, next);
}

/** This window's own plan folder, if one was picked here. Trimming is `chooseRoot`'s. */
function pinnedRoot(context: vscode.ExtensionContext): string | undefined {
  const v = context.workspaceState.get<unknown>(PINNED_KEY);
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/**
 * Only the value from the user's own settings file.
 *
 * `machine` scope already keeps a workspace from setting this, but the scope is
 * a promise about where VS Code accepts the key, not about what `get()` returns,
 * and the docs say a machine setting is also settable in remote settings.
 * Reading `globalValue` explicitly means a workspace-level key is ignored here
 * even if a future VS Code, or a mistake in our own `scope`, let one through.
 */
function settingRoot(): string | undefined {
  const v = vscode.workspace.getConfiguration('specsquad').inspect<string>('rootPath')?.globalValue;
  return typeof v === 'string' ? v : undefined;
}

function userName(): string {
  const configured = vscode.workspace.getConfiguration('specsquad').get<string>('userName') ?? '';
  // Invisible and direction characters would make the decisions log misleading.
  return cleanName(configured) || 'unknown';
}

async function findOpenSpecFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  for (const f of vscode.workspace.workspaceFolders ?? []) {
    try {
      const st = await vscode.workspace.fs.stat(vscode.Uri.joinPath(f.uri, 'openspec'));
      if (st.type & vscode.FileType.Directory) return f;
    } catch {
      /* next */
    }
  }
  return undefined;
}

function renderStatus(item: vscode.StatusBarItem, model: BoardModel, error?: Error, root?: string, external?: boolean): void {
  // A plain string, never a MarkdownString: a tooltip built from one would
  // render links, and the path can come from a settings file.
  //
  // The path is always shown, not only for a folder outside the workspace: the
  // header names the project, which an OpenSpec config can set to a product
  // name, so the folder is otherwise nowhere on screen and two windows reading
  // different repos look alike.
  const label = external ? 'Plan folder (outside this workspace)' : 'Plan folder';
  const where = root ? `${label}:\n${root}\n\n` : '';
  if (error) {
    item.text = '$(warning) SpecSquad';
    item.tooltip = `${where}SpecSquad could not read the plan. See the SpecSquad output for details.\n\nClick to open the SpecSquad dashboard.`;
    item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    return;
  }
  item.backgroundColor = undefined;
  item.text = model.next
    ? `$(checklist) ${model.summary.inProgress} in progress · next ${model.next.ref} (${model.next.tier})`
    : `$(checklist) ${model.summary.inProgress} in progress · nothing ready`;
  // Every state ends with the same line: the item is clickable in all of them,
  // and a status bar gives no other sign that it is.
  const click = 'Click to open the SpecSquad dashboard.';
  item.tooltip = model.next ? `${where}${model.next.text}\n${model.next.reason}\n\n${click}` : `${where}Nothing is ready to run.\n\n${click}`;
}
