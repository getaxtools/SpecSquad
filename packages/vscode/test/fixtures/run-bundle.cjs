// Loads the built extension bundle with a stand-in `vscode`, activates it on a repo and runs generateAgents; prints the output channel.
// usage: node run-bundle.cjs <repo root> <path to dist/extension.js>
const Module = require('module');
const path = require('path');
const root = process.argv[2], bundle = process.argv[3];
const stub = () => new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : stub()), apply: () => stub(), construct: () => stub() });
const lines = [];
const cmds = new Map();
const d = () => ({ dispose() {} });
const C = class { constructor() {} appendText() {} fire() {} dispose() {} };
const vs = Object.assign({ TreeItem: C, EventEmitter: class extends C { event = d }, MarkdownString: C, ThemeIcon: C, ThemeColor: C, RelativePattern: C, Diagnostic: C, CodeLens: C, Range: C, Disposable: { from: () => d() }, DiagnosticSeverity: { Error: 0, Warning: 1 } }, {
  FileType: { Directory: 2 }, StatusBarAlignment: { Left: 1 },
  Uri: { joinPath: (b, ...p) => ({ fsPath: path.join(b.fsPath, ...p) }), file: (p) => ({ fsPath: p }) },
  ConfigurationTarget: { Global: 1 },
  workspace: { workspaceFolders: [{ uri: { fsPath: root }, name: 'w', index: 0 }], textDocuments: [], getConfiguration: () => ({ get: () => '', inspect: () => undefined, update: async () => {} }), onDidOpenTextDocument: d, onDidChangeTextDocument: d, onDidCloseTextDocument: d, onDidChangeConfiguration: d,
    createFileSystemWatcher: () => ({ onDidCreate: d, onDidChange: d, onDidDelete: d, dispose() {} }),
    fs: { stat: async (u) => { const s = require('fs').statSync(u.fsPath); return { type: s.isDirectory() ? 2 : 1 }; } } },
  window: { createOutputChannel: () => ({ appendLine: (l) => lines.push(l), show() {}, dispose() {} }), createStatusBarItem: () => ({ show() {} }), registerTreeDataProvider: d, showErrorMessage: async () => undefined, showInformationMessage: async () => undefined, showOpenDialog: async () => undefined, visibleTextEditors: [] },
  languages: { createDiagnosticCollection: () => ({ set() {}, delete() {}, dispose() {} }), registerCodeLensProvider: d },
  commands: { registerCommand: (id, fn) => (cmds.set(id, fn), d()), executeCommand: async () => undefined },
});
const orig = Module._load;
Module._load = function (req, ...a) { return req === 'vscode' ? vs : orig.call(this, req, ...a); };
(async () => {
  const ext = require(bundle);
  await ext.activate({ subscriptions: [], extensionUri: { fsPath: root }, workspaceState: { get() {}, update: async () => {} }, globalState: { get() {}, update: async () => {} } });
  await cmds.get('specsquad.generateAgents')();
  console.log(lines.filter((l) => !l.startsWith('watching')).join('\n'));
})();
