import * as vscode from 'vscode';
import path from 'node:path';
import os from 'node:os';
import { ProjectStore, appendDecision, generateAgents, loadPolicy, safeWriteFile, DEFAULT_POLICY_YAML, DECISIONS_PATH, POLICY_PATH, PolicyError } from '@specsquad/core';
import { toBoardModel, type BoardModel } from './model.js';
import { BoardPanel } from './board.js';
import { NextUpProvider, RecentProvider } from './trees.js';
import { registerPolicyEditor, showUsageReport } from './policyEditor.js';

const DEBOUNCE_MS = 250;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const folder = await findOpenSpecFolder();
  if (!folder) return;
  const root = folder.uri.fsPath;
  const store = new ProjectStore(root);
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

  let model: BoardModel = toBoardModel(undefined);
  const nextUp = new NextUpProvider(root);
  const recent = new RecentProvider();
  const status = vscode.window.createStatusBarItem('specsquad.status', vscode.StatusBarAlignment.Left, 50);
  status.name = 'SpecSquad';
  status.command = 'specsquad.openBoard';
  status.show();

  const publish = () => {
    model = toBoardModel(store.project, store.error, { expanded: new Set() });
    nextUp.update(store.project);
    recent.update(store.project);
    BoardPanel.current?.update();
    renderStatus(status, model, store.error);
    if (store.error) output.appendLine(`[${new Date().toLocaleTimeString()}] ${store.error.message}`);
  };

  const fullReload = async () => {
    try {
      await store.load();
    } catch (e) {
      output.appendLine(`load failed: ${(e as Error).message}`);
    }
    publish();
  };

  // Batch file events: re-read only touched change folders / policy / decisions.
  const pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  const onFs = (uri: vscode.Uri) => {
    pending.add(path.relative(root, uri.fsPath).split(path.sep).join('/'));
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const batch = [...pending];
      pending.clear();
      try {
        await store.applyChanges(batch);
      } catch (e) {
        output.appendLine(`update failed: ${(e as Error).message}`);
      }
      publish();
    }, DEBOUNCE_MS);
  };
  for (const glob of ['openspec/changes/**', '.specsquad/*']) {
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, glob));
    w.onDidCreate(onFs);
    w.onDidChange(onFs);
    w.onDidDelete(onFs);
    context.subscriptions.push(w);
  }

  context.subscriptions.push(
    status,
    { dispose: () => clearTimeout(timer) },
    vscode.window.registerTreeDataProvider('specsquad.next', nextUp),
    vscode.window.registerTreeDataProvider('specsquad.recent', recent),
    vscode.commands.registerCommand('specsquad.openBoard', () =>
      BoardPanel.show(context.extensionUri, {
        root,
        project: () => store.project,
        error: () => store.error,
        refresh: fullReload,
        setOverride: async (taskKey, changeId, tier) => {
          try {
            const by = userName();
            await appendDecision(root, tier ? { by, kind: 'override', taskKey, changeId, tier } : { by, kind: 'clear', taskKey, changeId });
            await store.applyChanges([DECISIONS_PATH]);
          } catch (e) {
            await reportError('could not save the override', e as Error);
          }
          publish();
        },
      }),
    ),
    vscode.commands.registerCommand('specsquad.showReport', () => showUsageReport(root, store, reportError)),
    registerPolicyEditor(root, store, output),
    vscode.commands.registerCommand('specsquad.refresh', fullReload),
    vscode.commands.registerCommand('specsquad.copyNext', async () => {
      if (!model.next) return vscode.window.showInformationMessage('SpecSquad: nothing ready to run.');
      await vscode.env.clipboard.writeText(model.next.ref);
      vscode.window.setStatusBarMessage(`Copied ${model.next.ref}`, 2000);
    }),
    vscode.commands.registerCommand('specsquad.openPolicy', async () => {
      const uri = vscode.Uri.joinPath(folder.uri, ...POLICY_PATH.split('/'));
      try {
        await vscode.workspace.fs.stat(uri);
      } catch {
        const pick = await vscode.window.showInformationMessage(`No ${POLICY_PATH} yet. Create one from the default policy?`, 'Create', 'Cancel');
        if (pick !== 'Create') return;
        await safeWriteFile(root, POLICY_PATH, DEFAULT_POLICY_YAML);
      }
      await vscode.window.showTextDocument(uri);
    }),
    vscode.commands.registerCommand('specsquad.generateAgents', async () => {
      const r = await loadPolicy(root);
      if (!r.policy) return reportError('routing policy is invalid', new PolicyError(r.issues));
      const plan = await generateAgents(root, r.policy, { dryRun: true });
      if (!plan.written.length && !plan.removed.length) return vscode.window.showInformationMessage('SpecSquad: tier subagents are up to date.');
      const detail = [...plan.written.map((f) => `write  ${f}`), ...plan.removed.map((f) => `remove ${f}`)].join('\n');
      const pick = await vscode.window.showInformationMessage('Update SpecSquad tier subagents?', { modal: true, detail }, 'Update');
      if (pick !== 'Update') return;
      try {
        const done = await generateAgents(root, r.policy);
        vscode.window.showInformationMessage(`SpecSquad: wrote ${done.written.length}, removed ${done.removed.length} subagent file(s).`);
      } catch (e) {
        reportError('could not update tier subagents', e as Error);
      }
    }),
    vscode.commands.registerCommand('specsquad.openTask', async (relFile: unknown, line: unknown) => {
      // Callable by anyone (command URIs, other extensions): only open tasks.md of a change the store knows.
      if (typeof relFile !== 'string') return;
      const change = store.project?.changes.find((c) => `${c.dir}/tasks.md` === relFile && c.total > 0);
      if (!change) return;
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder.uri, ...change.dir.split('/'), 'tasks.md'));
      const ln = typeof line === 'number' && Number.isInteger(line) && line > 0 && line <= 1_000_000 ? line - 1 : 0;
      await vscode.window.showTextDocument(doc, { selection: new vscode.Range(ln, 0, ln, 0) });
    }),
  );

  await fullReload();
}

export function deactivate(): void {}

function userName(): string {
  const configured = vscode.workspace.getConfiguration('specsquad').get<string>('userName');
  let name = configured?.trim();
  if (!name) {
    try {
      name = os.userInfo().username;
    } catch {
      name = 'unknown';
    }
  }
  return name.replace(/[\x00-\x1f\x7f-\x9f‪-‮⁦-⁩]/g, '').slice(0, 100) || 'unknown';
}

async function findOpenSpecFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  for (const f of vscode.workspace.workspaceFolders ?? []) {
    try {
      await vscode.workspace.fs.stat(vscode.Uri.joinPath(f.uri, 'openspec'));
      return f;
    } catch {
      /* next */
    }
  }
  return undefined;
}

function renderStatus(item: vscode.StatusBarItem, model: BoardModel, error?: Error): void {
  if (error) {
    item.text = '$(warning) SpecSquad';
    item.tooltip = error.message;
    item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    return;
  }
  item.backgroundColor = undefined;
  const inProgress = model.columns.find((c) => c.status === 'in_progress')?.cards.length ?? 0;
  item.text = model.next
    ? `$(checklist) ${inProgress} in progress · next ${model.next.ref} (${model.next.tier})`
    : `$(checklist) ${inProgress} in progress · nothing ready`;
  item.tooltip = model.next ? `${model.next.text}\n${model.next.reason}\n\nClick to open the plan board.` : 'Open the SpecSquad plan board';
}
