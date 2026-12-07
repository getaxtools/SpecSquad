import * as vscode from 'vscode';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Project } from '@specsquad/core';
import { toBoardModel, type BoardModel } from './model.js';
import { checkOverride, isKnownRef, parseMessage, resolveOpenTarget, type WebviewMessage } from './messages.js';

export interface BoardHost {
  root: string;
  project(): Project | undefined;
  error(): Error | undefined;
  refresh(): Promise<void>;
  /** Persist an override (tier) or clear it (null). Called only after validation. */
  setOverride(taskKey: string, changeId: string, tier: string | null): Promise<void>;
}

export class BoardPanel {
  static current: BoardPanel | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  /** Cards the webview has expanded; only their tasks are sent. */
  private expanded = new Set<string>();
  private model: BoardModel;

  static show(extensionUri: vscode.Uri, host: BoardHost): void {
    if (BoardPanel.current) {
      BoardPanel.current.panel.reveal();
      BoardPanel.current.update();
      return;
    }
    const panel = vscode.window.createWebviewPanel('specsquad.board', 'SpecSquad Plan Board', vscode.ViewColumn.Active, {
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
    this.model = toBoardModel(host.project(), host.error(), { expanded: this.expanded });
    panel.webview.html = renderHtml(panel.webview, extensionUri);
    panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'icon.svg');
    panel.onDidDispose(() => this.dispose(), null, this.disposables);
    panel.webview.onDidReceiveMessage((raw) => this.onMessage(raw), null, this.disposables);
  }

  /** Rebuild from the current project and send it to the webview. */
  update(): void {
    this.model = toBoardModel(this.host.project(), this.host.error(), { expanded: this.expanded });
    void this.panel.webview.postMessage({ type: 'model', model: this.model });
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
        this.expanded = new Set(msg.dirs.filter((d) => known.has(d)));
        this.update();
        return;
      }
      case 'copy':
        if (isKnownRef(this.host.project(), msg.ref)) {
          await vscode.env.clipboard.writeText(msg.ref);
          vscode.window.setStatusBarMessage(`Copied ${msg.ref}`, 2000);
        }
        return;
      case 'override':
        return this.onOverride(msg);
      case 'open':
        return this.onOpen(msg);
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

  private async onOpen(msg: Extract<WebviewMessage, { type: 'open' }>): Promise<void> {
    const rel = resolveOpenTarget(this.model, msg);
    if (!rel) return;
    const abs = path.resolve(this.host.root, ...rel.split('/'));
    const back = path.relative(this.host.root, abs);
    if (back.startsWith('..') || path.isAbsolute(back)) return;
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
    const ln = msg.line ? msg.line - 1 : 0;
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
<title>SpecSquad Plan Board</title>
</head>
<body>
<header id="top"></header>
<main id="board" aria-label="Plan board"></main>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
