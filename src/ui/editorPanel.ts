import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ApiRequest, normalizeRequest, serializeRequest } from '../model/schema';
import { readRequest, writeRequest } from '../model/store';
import { buildRequest } from '../http/build';
import { ResponseData, sendRequest } from '../http/send';
import { EnvManager } from './env';
import { nonce } from './util';
import { confirmHosts } from './hostGate';

interface HistoryEntry {
  at: string;
  method: string;
  url: string;
  response: ResponseData;
}

/** One webview editor per request file. History lives in memory only. */
export class RequestPanel {
  private static panels = new Map<string, RequestPanel>();
  private static lastActive: RequestPanel | undefined;

  private history: HistoryEntry[] = [];
  private lastWritten = '';
  private inflight: AbortController | undefined;
  private disposables: vscode.Disposable[] = [];

  static open(ctx: vscode.ExtensionContext, env: EnvManager, file: string): RequestPanel {
    const existing = RequestPanel.panels.get(file);
    if (existing) {
      existing.panel.reveal();
      return existing;
    }
    const p = new RequestPanel(ctx, env, file);
    RequestPanel.panels.set(file, p);
    return p;
  }

  static active(): RequestPanel | undefined {
    for (const p of RequestPanel.panels.values()) if (p.panel.active) return p;
    return RequestPanel.lastActive;
  }

  /** Called when files change on disk (rename/delete/external edit). */
  static onFileChanged(file: string): void {
    RequestPanel.panels.get(file)?.reloadFromDisk();
  }

  static onFileDeleted(file: string): void {
    RequestPanel.panels.get(file)?.panel.dispose();
  }

  static onFileRenamed(oldFile: string, newFile: string): void {
    const p = RequestPanel.panels.get(oldFile);
    if (!p) return;
    RequestPanel.panels.delete(oldFile);
    p.file = newFile;
    RequestPanel.panels.set(newFile, p);
    p.reloadFromDisk(true);
  }

  static disposeAll(): void {
    for (const p of RequestPanel.panels.values()) p.panel.dispose();
  }

  private readonly panel: vscode.WebviewPanel;

  private constructor(private ctx: vscode.ExtensionContext, private env: EnvManager, private file: string) {
    this.panel = vscode.window.createWebviewPanel('plainwire.request', path.basename(file, '.json'), vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')],
    });
    this.panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'icon.png');
    this.panel.webview.html = this.html();
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) RequestPanel.lastActive = this;
    }, null, this.disposables);
    this.panel.webview.onDidReceiveMessage((m) => this.onMessage(m), null, this.disposables);
    this.disposables.push(env.onDidChange(() => this.postEnv()));
    RequestPanel.lastActive = this;
  }

  private dispose(): void {
    this.inflight?.abort();
    RequestPanel.panels.delete(this.file);
    if (RequestPanel.lastActive === this) RequestPanel.lastActive = undefined;
    this.disposables.forEach((d) => d.dispose());
  }

  private load(): ApiRequest | undefined {
    try {
      const r = readRequest(this.file);
      this.lastWritten = serializeRequest(r);
      this.panel.title = r.name;
      return r;
    } catch (e) {
      void vscode.window.showErrorMessage(`Cannot open ${path.basename(this.file)}: ${(e as Error).message}`);
      return undefined;
    }
  }

  private reloadFromDisk(force = false): void {
    if (!fs.existsSync(this.file)) return;
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      return;
    }
    if (!force && text === this.lastWritten) return; // our own write
    const r = this.load();
    if (r) void this.panel.webview.postMessage({ type: 'load', request: r, file: this.relFile() });
  }

  private relFile(): string {
    const ws = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(this.file));
    return ws ? path.relative(ws.uri.fsPath, this.file) : this.file;
  }

  private postEnv(): void {
    void this.panel.webview.postMessage({ type: 'env', active: this.env.active ?? null });
  }

  private save(raw: unknown): ApiRequest | undefined {
    try {
      const req = normalizeRequest(raw);
      const text = serializeRequest(req);
      if (text !== this.lastWritten) {
        writeRequest(this.file, req);
        this.lastWritten = text;
      }
      this.panel.title = req.name;
      return req;
    } catch (e) {
      void this.panel.webview.postMessage({ type: 'error', message: (e as Error).message });
      return undefined;
    }
  }

  /** Trigger a send from outside (command/keybinding). */
  requestSend(): void {
    void this.panel.webview.postMessage({ type: 'triggerSend' });
  }

  private async send(raw: unknown): Promise<void> {
    const req = this.save(raw);
    if (!req) return;
    const maps = this.env.varMaps();
    const built = buildRequest(req, maps);
    if (!built.url) {
      void this.panel.webview.postMessage({ type: 'error', message: 'URL is empty.' });
      return;
    }
    if (!(await confirmHosts(this.ctx, [{ name: req.name, request: req }], maps))) {
      void this.panel.webview.postMessage({ type: 'error', message: 'Send cancelled: host not confirmed.' });
      return;
    }
    this.inflight?.abort();
    const ctrl = new AbortController();
    this.inflight = ctrl;
    void this.panel.webview.postMessage({ type: 'sending', missing: built.missingVars });
    const timeoutMs = vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000);
    const response = await sendRequest(built, { timeoutMs, signal: ctrl.signal });
    if (this.inflight !== ctrl) return; // superseded
    this.inflight = undefined;
    const entry: HistoryEntry = { at: new Date().toLocaleTimeString(), method: built.method, url: built.url, response };
    const max = Math.max(1, vscode.workspace.getConfiguration('plainwire').get<number>('historySize', 20));
    this.history.unshift(entry);
    this.history.length = Math.min(this.history.length, max);
    void this.panel.webview.postMessage({
      type: 'response',
      entry,
      history: this.history.map((h, i) => ({ i, label: `${h.at} - ${h.response.status || 'ERR'} ${h.method} ${h.url}` })),
      missing: built.missingVars,
    });
  }

  private async onMessage(m: { type: string; request?: unknown; index?: number; text?: string }): Promise<void> {
    switch (m.type) {
      case 'ready': {
        const r = this.load();
        if (r) void this.panel.webview.postMessage({ type: 'load', request: r, file: this.relFile() });
        this.postEnv();
        break;
      }
      case 'save':
        this.save(m.request);
        break;
      case 'send':
        await this.send(m.request);
        break;
      case 'cancel':
        this.inflight?.abort();
        break;
      case 'history': {
        const h = this.history[m.index ?? 0];
        if (h) void this.panel.webview.postMessage({ type: 'response', entry: h, history: null, missing: [] });
        break;
      }
      case 'switchEnv':
        await vscode.commands.executeCommand('plainwire.switchEnvironment');
        break;
      case 'openFile':
        await vscode.window.showTextDocument(vscode.Uri.file(this.file), { viewColumn: vscode.ViewColumn.Beside });
        break;
      case 'copy':
        if (typeof m.text === 'string') await vscode.env.clipboard.writeText(m.text);
        break;
    }
  }

  private html(): string {
    const w = this.panel.webview;
    const n = nonce();
    const js = w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'editor.js'));
    const css = w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'editor.css'));
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource}; script-src 'nonce-${n}'; img-src ${w.cspSource} data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}"><title>Request</title></head>
<body>
<div id="app"></div>
<script nonce="${n}" src="${js}"></script>
</body></html>`;
  }
}
