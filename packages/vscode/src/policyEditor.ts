import * as vscode from 'vscode';
import path from 'node:path';
import {
  buildUsageReport,
  dryRun,
  encodeProjectPath,
  formatUsageReport,
  parsePolicy,
  scanSubagentRuns,
  POLICY_PATH,
  type DryRunResult,
  type ProjectStore,
} from '@specsquad/core';

const DEBOUNCE_MS = 300;

/**
 * routing.yaml editing support, no YAML extension needed:
 *  - diagnostics from SpecSquad's own validator, at the reported line
 *  - a CodeLens at the top showing how many open tasks the (unsaved) edit would move,
 *    with a Quick Pick listing them (plain text only)
 */
export function registerPolicyEditor(root: string, store: ProjectStore, output: vscode.OutputChannel): { disposable: vscode.Disposable; showDryRun: () => Promise<void> } {
  const policyFile = path.join(root, ...POLICY_PATH.split('/'));
  const isPolicy = (doc: vscode.TextDocument) => doc.uri.scheme === 'file' && path.normalize(doc.uri.fsPath).toLowerCase() === path.normalize(policyFile).toLowerCase();
  const diagnostics = vscode.languages.createDiagnosticCollection('specsquad');
  const lensEmitter = new vscode.EventEmitter<void>();
  let lastDryRun: DryRunResult | undefined;
  let lastValid = true;
  let timer: NodeJS.Timeout | undefined;

  const check = (doc: vscode.TextDocument) => {
    if (!isPolicy(doc)) return;
    const { policy, issues } = parsePolicy(doc.getText());
    diagnostics.set(
      doc.uri,
      issues.map((i) => {
        const line = Math.min(Math.max((i.line ?? 1) - 1, 0), Math.max(doc.lineCount - 1, 0));
        const range = doc.lineAt(line).range;
        const d = new vscode.Diagnostic(range, `${i.path ? `${i.path}: ` : ''}${i.message}`, i.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
        d.source = 'SpecSquad';
        return d;
      }),
    );
    lastValid = !!policy;
    lastDryRun = policy && store.project ? dryRun(store.project, policy) : undefined;
    lensEmitter.fire();
  };
  const schedule = (doc: vscode.TextDocument) => {
    if (!isPolicy(doc)) return;
    clearTimeout(timer);
    timer = setTimeout(() => check(doc), DEBOUNCE_MS);
  };

  const lenses: vscode.CodeLensProvider = {
    onDidChangeCodeLenses: lensEmitter.event,
    provideCodeLenses(doc) {
      if (!isPolicy(doc)) return [];
      const top = new vscode.Range(0, 0, 0, 0);
      let title: string;
      if (!lastValid) title = 'SpecSquad: policy has errors — fix them to preview routing';
      else if (!lastDryRun) title = 'SpecSquad: preview not available yet';
      else if (!lastDryRun.changed.length) title = `SpecSquad: no open task changes tier (${lastDryRun.openTasks} open)`;
      else title = `SpecSquad: ${lastDryRun.changed.length} of ${lastDryRun.openTasks} open task(s) would change tier — show`;
      return [new vscode.CodeLens(top, { title, command: 'specsquad.showDryRun' })];
    },
  };

  const showDryRun = async () => {
    const editor = vscode.window.visibleTextEditors.find((e) => isPolicy(e.document));
    if (!editor) {
      // The preview compares unsaved edits with the plan: open the rules first.
      await vscode.commands.executeCommand('specsquad.openPolicy');
      vscode.window.showInformationMessage('SpecSquad: edit the routing rules. The line at the top shows which open tasks would move.');
      return;
    }
    check(editor.document);
    if (!lastDryRun) return;
    if (!lastDryRun.changed.length) {
      vscode.window.showInformationMessage('SpecSquad: this policy does not change any open task.');
      return;
    }
    await vscode.window.showQuickPick(
      lastDryRun.changed.map((c) => ({
        label: `${c.ref}  ${c.from.tier} → ${c.to.tier}`,
        description: `${c.from.model}/${c.from.effort} → ${c.to.model}/${c.to.effort}`,
        detail: `${c.text} — ${c.to.reason}`,
      })),
      { title: 'Open tasks whose routing would change', matchOnDetail: true, placeHolder: 'Save routing.yaml to apply' },
    );
  };

  for (const doc of vscode.workspace.textDocuments) check(doc);
  output.appendLine(`watching ${POLICY_PATH} for edits`);

  const disposable = vscode.Disposable.from(
    diagnostics,
    lensEmitter,
    { dispose: () => clearTimeout(timer) },
    vscode.languages.registerCodeLensProvider({ scheme: 'file', pattern: new vscode.RelativePattern(root, POLICY_PATH) }, lenses),
    vscode.workspace.onDidOpenTextDocument(check),
    vscode.workspace.onDidChangeTextDocument((e) => schedule(e.document)),
    vscode.workspace.onDidCloseTextDocument((doc) => isPolicy(doc) && diagnostics.delete(doc.uri)),
  );
  return { disposable, showDryRun };
}

const TRANSCRIPTS_KEY = 'specsquad.transcriptsDir';

/** The user-level setting only: a workspace's .vscode/settings.json cannot choose what is read. */
const configuredTranscriptsDir = () => vscode.workspace.getConfiguration('specsquad').inspect<string>('transcriptsDir')?.globalValue?.trim() || undefined;

/**
 * The Claude Code transcripts folder for this workspace: the folder the user picked for it before
 * (kept in this workspace's local storage, not in the repo), else the user-level setting, else ask
 * once. With `pickAgain`, always ask. SpecSquad does not look in the home folder by itself.
 */
async function transcriptsDir(root: string, memory: vscode.Memento, pickAgain: boolean): Promise<string | undefined> {
  if (!pickAgain) {
    const remembered = memory.get<string>(TRANSCRIPTS_KEY);
    if (remembered) {
      const ok = await vscode.workspace.fs.stat(vscode.Uri.file(remembered)).then((st) => !!(st.type & vscode.FileType.Directory), () => false);
      if (ok) return remembered;
    }
    const configured = configuredTranscriptsDir();
    if (configured) return configured;
  }
  const pick = await vscode.window.showInformationMessage(
    'SpecSquad: choose the Claude Code transcripts folder for this project.',
    { modal: true, detail: `It is the folder named ${encodeProjectPath(root)} inside Claude Code's projects folder. SpecSquad only reads it, and remembers your choice for this workspace.` },
    'Choose Folder',
  );
  if (pick !== 'Choose Folder') return undefined;
  const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Use This Folder' });
  const dir = picked?.[0]?.fsPath;
  if (dir) await memory.update(TRANSCRIPTS_KEY, dir);
  return dir;
}

/** Tokens/cost per tier and task from Claude Code's local transcripts, shown as a plain-text document. */
export async function showUsageReport(
  root: string,
  store: ProjectStore,
  memory: vscode.Memento,
  reportError: (summary: string, e: Error) => Promise<void>,
): Promise<void> {
  const project = store.project;
  if (!project) return reportError('the project is not loaded', store.error ?? new Error('no project'));
  let dir = await transcriptsDir(root, memory, false);
  if (!dir) return;
  try {
    let runs = await scanSubagentRuns(dir);
    if (!runs.length) {
      const again = await vscode.window.showInformationMessage(
        'SpecSquad: no SpecSquad runs found in that folder yet.',
        'Choose Another Folder',
        'Show Report',
      );
      if (again === 'Choose Another Folder') {
        dir = await transcriptsDir(root, memory, true);
        if (!dir) return;
        runs = await scanSubagentRuns(dir);
      } else if (again !== 'Show Report') return;
    }
    const report = buildUsageReport(project, runs, dir);
    const doc = await vscode.workspace.openTextDocument({ language: 'plaintext', content: `SpecSquad cost report\n${new Date().toLocaleString()}\n\n${formatUsageReport(report, 50)}\n` });
    await vscode.window.showTextDocument(doc, { preview: true });
  } catch (e) {
    await reportError('could not build the cost report', e as Error);
  }
}
