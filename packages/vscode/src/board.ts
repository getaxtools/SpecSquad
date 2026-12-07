import * as vscode from 'vscode';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { BoardModel } from './model.js';
import { isKnownRef, parseMessage, resolveOpenTarget } from './messages.js';

export class BoardPanel {
  static current: BoardPanel | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  static show(extensionUri: vscode.Uri, root: string, getModel: () => BoardModel, refresh: () => Promise<void>): void {
    if (BoardPanel.current) {
      BoardPanel.current.panel.reveal();
      BoardPanel.current.update(getModel());
      return;
    }
    const panel = vscode.window.createWebviewPanel('specsquad.board', 'SpecSquad Plan Board', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: false,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
    });
    BoardPanel.current = new BoardPanel(panel, extensionUri, root, getModel, refresh);
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    private readonly root: string,
    private readonly getModel: () => BoardModel,
    private readonly refresh: () => Promise<void>,
  ) {
    panel.webview.html = renderHtml(panel.webview, extensionUri);
    panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'icon.svg');
    panel.onDidDispose(() => this.dispose(), null, this.disposables);
    panel.webview.onDidReceiveMessage((raw) => this.onMessage(raw), null, this.disposables);
  }

  update(model: BoardModel): void {
    void this.panel.webview.postMessage({ type: 'model', model });
  }

  private async onMessage(raw: unknown): Promise<void> {
    const msg = parseMessage(raw);
    if (!msg) return;
    const model = this.getModel();
    switch (msg.type) {
      case 'ready':
        this.update(model);
        return;
      case 'refresh':
        await this.refresh();
        return;
      case 'copy':
        if (isKnownRef(model, msg.ref)) {
          await vscode.env.clipboard.writeText(msg.ref);
          vscode.window.setStatusBarMessage(`Copied ${msg.ref}`, 2000);
        }
        return;
      case 'open': {
        const rel = resolveOpenTarget(model, msg);
        if (!rel) return;
        const abs = path.resolve(this.root, ...rel.split('/'));
        const back = path.relative(this.root, abs);
        if (back.startsWith('..') || path.isAbsolute(back)) return;
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
        const ln = msg.line ? msg.line - 1 : 0;
        await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, selection: new vscode.Range(ln, 0, ln, 0) });
        return;
      }
    }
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
