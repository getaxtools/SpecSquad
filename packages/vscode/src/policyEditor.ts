import * as vscode from 'vscode';
import path from 'node:path';
import {
  dryRun,
  parsePolicy,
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

/**
 * Usage and Cost lives in the SpecSquad CLI: the extension does not read agent transcripts.
 * Shows the command to run in this folder and offers to copy it.
 */
export async function showUsageReport(): Promise<void> {
  const command = 'specsquad report';
  const pick = await vscode.window.showInformationMessage(
    'SpecSquad: Usage and Cost is in the SpecSquad command line tool.',
    { modal: true, detail: `Run "${command}" in this folder to see tokens, and cost if you set prices, per tier and per task. The extension itself does not read agent transcripts.` },
    'Copy Command',
  );
  if (pick === 'Copy Command') {
    await vscode.env.clipboard.writeText(command);
    vscode.window.setStatusBarMessage('SpecSquad: copied "specsquad report"', 3000);
  }
}
