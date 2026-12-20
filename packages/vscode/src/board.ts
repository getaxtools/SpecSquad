import * as vscode from 'vscode';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { isPathInside, type Project } from '@specsquad/core';
import { MAX_TASKS_SENT, noOpenSpecModel, toBoardModel, type BoardModel } from './model.js';
import { checkOverride, isKnownRef, parseMessage, resolveCapabilityTarget, resolveOpenTarget, type DashboardAction, type WebviewMessage } from './messages.js';

export interface BoardHost {
  /** Folder with the loaded plan; undefined while the workspace has no openspec/ folder. */
  root(): string | undefined;
  projectName(): string;
  /**
   * The plan folder's full path when it is not in the open workspace, so the
   * board can say which repo it is showing. Undefined for a workspace plan,
   * where the folder name is already on screen in the file explorer.
   */
  externalRoot(): string | undefined;
  /** The `specsquad.vocabulary` setting, read fresh so a change needs no reload. */
  vocabulary(): string | undefined;
  project(): Project | undefined;
  error(): Error | undefined;
  refresh(): Promise<void>;
  /** Run one allow-listed dashboard button. */
  runAction(id: DashboardAction): Promise<void>;
  /** Persist an override (tier) or clear it (null). Called only after validation. */
  setOverride(taskKey: string, changeId: string, tier: string | null): Promise<void>;
}

export class BoardPanel {
  static current: BoardPanel | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  /**
   * Which tasks to send: the cards the Board view has expanded, or (Tasks view) every
   * active change's tasks, archived ones too when "Show finished" is on, up to MAX_TASKS_SENT.
   */
  private tasksFor: { all: false; dirs: Set<string> } | { all: true; finished: boolean } = { all: false, dirs: new Set() };
  private model: BoardModel;

  static show(extensionUri: vscode.Uri, host: BoardHost): void {
    if (BoardPanel.current) {
      BoardPanel.current.panel.reveal();
      BoardPanel.current.update();
      return;
    }
    const panel = vscode.window.createWebviewPanel('specsquad.board', 'SpecSquad Dashboard', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: false,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
    });
    BoardPanel.current = new BoardPanel(panel, extensionUri, host);
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    private readonly host: BoardHost,
  ) {
    this.model = this.build();
    panel.webview.html = renderHtml(panel.webview, extensionUri);
    panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'icon.svg');
    panel.onDidDispose(() => this.dispose(), null, this.disposables);
    panel.webview.onDidReceiveMessage((raw) => this.onMessage(raw), null, this.disposables);
  }

  /** Rebuild from the current project and send it to the webview. */
  update(): void {
    this.model = this.build();
    void this.panel.webview.postMessage({ type: 'model', model: this.model });
  }

  private build(): BoardModel {
    if (!this.host.root()) return noOpenSpecModel(this.host.projectName());
    const project = this.host.project();
    const t = this.tasksFor;
    const externalRoot = this.host.externalRoot();
    const vocabulary = this.host.vocabulary();
    if (!t.all) return toBoardModel(project, this.host.error(), { expanded: t.dirs, externalRoot, vocabulary });
    const dirs = new Set((project?.changes ?? []).filter((c) => !c.archived || t.finished).map((c) => c.dir));
    return toBoardModel(project, this.host.error(), { expanded: dirs, maxTasks: MAX_TASKS_SENT, externalRoot, vocabulary });
  }

  private async onMessage(raw: unknown): Promise<void> {
    const msg = parseMessage(raw);
    if (!msg) return;
    switch (msg.type) {
      case 'ready':
        this.update();
        return;
      case 'refresh':
        await this.host.refresh();
        return;
      case 'expand': {
        const known = new Set(this.host.project()?.changes.map((c) => c.dir) ?? []);
        this.tasksFor = msg.all ? { all: true, finished: msg.finished === true } : { all: false, dirs: new Set(msg.dirs.filter((d) => known.has(d))) };
        this.update();
        return;
      }
      case 'action':
        await this.host.runAction(msg.id);
        return;
      case 'copy':
        if (isKnownRef(this.host.project(), msg.ref)) {
          await vscode.env.clipboard.writeText(msg.ref);
          vscode.window.setStatusBarMessage(`Copied ${msg.ref}`, 2000);
        }
        return;
      case 'setVocabulary':
        // The id was checked against the shipped vocabularies in parseMessage,
        // so what reaches the setting is one of three known values.
        try {
          await vscode.workspace.getConfiguration('specsquad').update('vocabulary', msg.id, vscode.ConfigurationTarget.Global);
        } catch {
          this.update(); // put the webview's picker back to what is really set
        }
        return;
      case 'override':
        return this.onOverride(msg);
      case 'open':
        return this.onOpen(msg);
      case 'openCapability':
        return this.openAt(resolveCapabilityTarget(this.model, msg), msg.line);
    }
  }

  private async onOverride(msg: Extract<WebviewMessage, { type: 'override' }>): Promise<void> {
    const check = checkOverride(this.host.project(), msg);
    if (!check.ok) {
      this.update(); // put the webview's dropdown back
      return;
    }
    if (msg.tier === check.from && msg.tier !== null) return;
    await this.host.setOverride(msg.key, check.changeId, msg.tier);
  }

  private onOpen(msg: Extract<WebviewMessage, { type: 'open' }>): Promise<void> {
    return this.openAt(resolveOpenTarget(this.model, msg), msg.line);
  }

  /**
   * Open a repo-relative path the resolver produced from the model.
   *
   * `rel` is undefined when the model does not hold what the message named, in
   * which case nothing opens. `isPathInside` stays a backstop and is never the
   * only control: every caller resolves against the model first.
   */
  private async openAt(rel: string | undefined, line?: number): Promise<void> {
    const root = this.host.root();
    if (!root || !rel) return;
    const abs = path.resolve(root, ...rel.split('/'));
    if (!isPathInside(root, abs)) return;
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
    const ln = line ? line - 1 : 0;
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, selection: new vscode.Range(ln, 0, ln, 0) });
  }

  private dispose(): void {
    BoardPanel.current = undefined;
    for (const d of this.disposables.splice(0)) d.dispose();
  }
}

function renderHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = randomBytes(16).toString('base64');
  const script = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'board.js'));
  const style = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'board.css'));
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
    `img-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>SpecSquad Dashboard</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
