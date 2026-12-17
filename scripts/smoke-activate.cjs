// Activation smoke test: loads the bundled dist/extension.js with a minimal
// stub of the `vscode` API, calls activate(), and checks that every command
// contributed in package.json is registered. No VS Code / display required.
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const registered = new Set();
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lac-smoke-'));
const noop = () => {};
const disposable = { dispose: noop };
class EventEmitter { constructor() { this.event = () => disposable; } fire() {} dispose() {} }
const vscodeStub = {
  EventEmitter,
  Uri: { file: (p) => ({ fsPath: p, path: p }), joinPath: (u, ...p) => ({ fsPath: path.join(u.fsPath, ...p) }) },
  ThemeIcon: class { constructor(id) { this.id = id; } static Folder = 'folder'; },
  TreeItem: class { constructor(label, state) { this.label = label; this.collapsibleState = state; } },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ViewColumn: { Active: -1, Beside: -2 },
  RelativePattern: class { constructor(b, p) { this.base = b; this.pattern = p; } },
  window: {
    createOutputChannel: () => ({ appendLine: noop, show: noop, dispose: noop }),
    createStatusBarItem: () => ({ show: noop, dispose: noop }),
    createTreeView: () => ({ selection: [], dispose: noop }),
    registerWebviewPanelSerializer: () => ({ dispose: noop }),
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
  },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: ws }, name: 'ws', index: 0 }],
    getConfiguration: () => ({ get: (_k, d) => d, inspect: () => undefined }),
    createFileSystemWatcher: () => ({ onDidCreate: noop, onDidDelete: noop, onDidChange: noop, dispose: noop }),
    onDidChangeConfiguration: () => disposable,
    onDidChangeWorkspaceFolders: () => disposable,
    onDidSaveTextDocument: () => disposable,
  },
  commands: { registerCommand: (id) => { registered.add(id); return disposable; }, executeCommand: async () => undefined },
};

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) { return req === 'vscode' ? 'vscode' : origResolve.call(this, req, ...rest); };
require.cache.vscode = { id: 'vscode', filename: 'vscode', loaded: true, exports: vscodeStub };

const ext = require(path.resolve(__dirname, '..', 'dist', 'extension.js'));
const state = new Map();
const ctx = {
  subscriptions: [],
  extensionUri: { fsPath: path.resolve(__dirname, '..') },
  workspaceState: { get: (k) => state.get(k), update: async (k, v) => state.set(k, v) },
  secrets: { get: async () => undefined, store: async () => undefined, delete: async () => undefined, onDidChange: () => ({ dispose() {} }) },
};
ext.activate(ctx);
const pkg = require('../package.json');
const expected = pkg.contributes.commands.map((c) => c.command);
const missing = expected.filter((c) => !registered.has(c));
const extra = [...registered].filter((c) => !expected.includes(c));
console.log(`registered ${registered.size} commands; contributed ${expected.length}`);
if (missing.length || extra.length) {
  console.error('MISMATCH missing=', missing, 'extra=', extra);
  process.exit(1);
}
ext.deactivate();
console.log('SMOKE OK');
