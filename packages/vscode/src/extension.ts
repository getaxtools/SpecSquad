import * as vscode from 'vscode';
import path from 'node:path';
import { Batcher, ProjectStore, appendDecision, cleanName, planAgents, loadPolicy, safeWriteFile, DEFAULT_POLICY_YAML, DECISIONS_PATH, POLICY_PATH, PolicyError } from '@specsquad/core';
import { toBoardModel, type BoardModel } from './model.js';
import { BoardPanel, type BoardHost } from './board.js';
import type { DashboardAction } from './messages.js';
import { NextUpProvider, RecentProvider } from './trees.js';
import { registerPolicyEditor, showUsageReport } from './policyEditor.js';

const WALKTHROUGH = 'getaxtools.specsquad-vscode#specsquad.start';

/** What exists once a folder with openspec/ is loaded. */
interface Session {
  folder: vscode.WorkspaceFolder;
  root: string;
  store: ProjectStore;
  model: BoardModel;
  reload(): Promise<void>;
  showDryRun(): Promise<void>;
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
    session.model = toBoardModel(store.project, store.error, { expanded: new Set() });
    nextUp.update(store.project);
    recent.update(store.project);
    BoardPanel.current?.update();
    renderStatus(status, session.model, store.error);
    if (store.error) output.appendLine(`[${new Date().toLocaleTimeString()}] ${store.error.message}`);
  };

  const start = async (folder: vscode.WorkspaceFolder) => {
    if (session) return;
    const root = folder.uri.fsPath;
    const store = new ProjectStore(root);
    const policy = registerPolicyEditor(root, store, output);
    const reload = async () => {
      try {
        await store.load();
      } catch (e) {
        output.appendLine(`load failed: ${(e as Error).message}`);
      }
      publish();
    };
    session = { folder, root, store, model: toBoardModel(undefined), reload, showDryRun: policy.showDryRun };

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
      batcher.add(path.relative(root, uri.fsPath).split(path.sep).join('/'));
    };
    for (const glob of ['openspec/changes/**', '.specsquad/*']) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, glob));
      w.onDidCreate(onFs);
      w.onDidChange(onFs);
      w.onDidDelete(onFs);
      context.subscriptions.push(w);
    }
    context.subscriptions.push(policy.disposable, { dispose: () => batcher.stop() });
    await vscode.commands.executeCommand('setContext', 'specsquad.active', true);
    status.show();
    await reload();
  };

  /** Commands other than the dashboard need a loaded plan; say so instead of failing silently. */
  const withSession = (run: (s: Session) => unknown) => async () => {
    if (session) return run(session);
    const pick = await vscode.window.showInformationMessage('SpecSquad needs a folder with an openspec/ directory.', 'Open Dashboard', 'Get Started');
    if (pick === 'Open Dashboard') openDashboard();
    if (pick === 'Get Started') getStarted();
  };

  const getStarted = () => vscode.commands.executeCommand('workbench.action.openWalkthrough', WALKTHROUGH, false);

  const actions: Record<DashboardAction, () => unknown> = {
    routingRules: () => vscode.commands.executeCommand('specsquad.openPolicy'),
    setUpAgents: () => vscode.commands.executeCommand('specsquad.generateAgents'),
    usage: () => vscode.commands.executeCommand('specsquad.showReport'),
    openFolder: () => vscode.commands.executeCommand('workbench.action.files.openFolder'),
    getStarted,
  };

  const host: BoardHost = {
    root: () => session?.root,
    projectName: () => session?.folder.name ?? vscode.workspace.workspaceFolders?.[0]?.name ?? '',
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
  const openDashboard = () => BoardPanel.show(context.extensionUri, host);

  context.subscriptions.push(
    status,
    vscode.window.registerTreeDataProvider('specsquad.next', nextUp),
    vscode.window.registerTreeDataProvider('specsquad.recent', recent),
    vscode.commands.registerCommand('specsquad.openBoard', openDashboard),
    vscode.commands.registerCommand('specsquad.getStarted', getStarted),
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
        const uri = vscode.Uri.joinPath(s.folder.uri, ...POLICY_PATH.split('/'));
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
            const target = vscode.Uri.joinPath(s.folder.uri, ...f.relPath.split('/'));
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
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(session.folder.uri, ...change.dir.split('/'), 'tasks.md'));
      const ln = typeof line === 'number' && Number.isInteger(line) && line > 0 && line <= 1_000_000 ? line - 1 : 0;
      await vscode.window.showTextDocument(doc, { selection: new vscode.Range(ln, 0, ln, 0) });
    }),
  );

  const folder = await findOpenSpecFolder();
  if (folder) return start(folder);

  // No plan yet: start as soon as an openspec/ folder appears in the workspace,
  // then drop these watchers so later file events do not re-check every folder.
  const bootWatchers: vscode.FileSystemWatcher[] = [];
  const onCreate = async () => {
    if (session) return;
    const found = await findOpenSpecFolder();
    if (!found || session) return;
    await start(found);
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

function renderStatus(item: vscode.StatusBarItem, model: BoardModel, error?: Error): void {
  if (error) {
    item.text = '$(warning) SpecSquad';
    item.tooltip = 'SpecSquad could not read the plan. See the SpecSquad output for details.';
    item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    return;
  }
  item.backgroundColor = undefined;
  item.text = model.next
    ? `$(checklist) ${model.summary.inProgress} in progress · next ${model.next.ref} (${model.next.tier})`
    : `$(checklist) ${model.summary.inProgress} in progress · nothing ready`;
  item.tooltip = model.next ? `${model.next.text}\n${model.next.reason}\n\nClick to open the SpecSquad dashboard.` : 'Open the SpecSquad dashboard';
}
