/**
 * Load test panel: pick VUs / duration / rate cap, confirm non-loopback hosts
 * (same rule and caps as `plainwire load`), live chart, summary, Stop.
 */
import * as vscode from 'vscode';
import { LOAD_CAPS, validateLoadConfig } from '../load/caps';
import { LoadReport, needsConfirmation, runLoad, targetOrigins } from '../load/engine';
import { RunItem } from '../runner/runner';
import { sendRequest } from '../http/send';
import { sessionRedactor } from '../security/redact';
import { isStreaming } from '../model/schema';
import { EnvManager } from './env';
import { uploadReader } from './uploads';
import { nonce } from './util';
import { loadCsp } from './csp';

export class LoadPanel {
  private panel: vscode.WebviewPanel;
  private running = false;
  private stopRequested = false;

  constructor(private ctx: vscode.ExtensionContext, private env: EnvManager, private title: string, private items: RunItem[]) {
    this.panel = vscode.window.createWebviewPanel('plainwire.load', `Load: ${title}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')],
    });
    this.panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'icon.png');
    this.panel.webview.html = this.html();
    this.panel.onDidDispose(() => { this.stopRequested = true; });
    this.panel.webview.onDidReceiveMessage((m) => void this.onMessage(m));
  }

  private post(m: Record<string, unknown>): void {
    void this.panel.webview.postMessage(m);
  }

  private async onMessage(raw: unknown): Promise<void> {
    if (typeof raw !== 'object' || raw === null) return;
    const m = raw as { type?: unknown; vus?: unknown; duration?: unknown; rps?: unknown };
    if (m.type === 'ready') {
      const runnable = this.items.filter((i) => i.request && !isStreaming(i.request)).length;
      this.post({ type: 'init', title: this.title, env: this.env.active ?? null, requests: runnable, skipped: this.items.length - runnable, caps: LOAD_CAPS });
    } else if (m.type === 'stop') {
      this.stopRequested = true;
    } else if (m.type === 'start') {
      await this.start(Number(m.vus), Number(m.duration), Number(m.rps));
    }
  }

  private async start(vus: number, durationSeconds: number, rps: number): Promise<void> {
    if (this.running) return;
    const fail = (message: string) => this.post({ type: 'error', message });
    const bad = validateLoadConfig({ vus, durationSeconds, rps });
    if (bad) return fail(bad.replace('--vus', 'VUs').replace('--duration', 'Duration').replace('--rps', 'Rate cap'));
    const maps = this.env.fileVarMaps();
    const t = targetOrigins(this.items, maps);
    if ('error' in t) return fail(sessionRedactor.redact(t.error));
    if (!t.origins.length) return fail('Nothing to load-test: no HTTP requests here (WebSocket, SSE, Socket.IO and gRPC are skipped).');
    const need = needsConfirmation(t.origins);
    if (need.length) {
      const ok = 'I own or may load-test these hosts';
      const pick = await vscode.window.showWarningMessage(
        `Load test: ${vus} VU${vus === 1 ? '' : 's'} for ${durationSeconds}s${rps ? `, at most ${rps} req/s` : ', no rate cap'} will send to:\n\n${need.join('\n')}\n\nThis generates load. Only run it against hosts you own or are allowed to test.`,
        { modal: true }, ok);
      if (pick !== ok) return fail('Not confirmed; nothing was sent.');
    }
    const sendable = this.items.flatMap((it) => (it.request && !isStreaming(it.request) ? [{ name: it.label, request: it.request }] : []));
    const readFile = await uploadReader(this.env.root, sendable, maps);
    if (!readFile) return fail('Cancelled: file outside the workspace not confirmed; nothing was sent.');
    this.running = true;
    this.stopRequested = false;
    this.post({ type: 'started', vus, duration: durationSeconds, rps, origins: t.origins });
    let report: LoadReport;
    try {
      report = await runLoad(this.items, {
        vus, durationSeconds, rps, maps, send: sendRequest, allowedOrigins: t.origins,
        timeoutMs: vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000),
        redactor: sessionRedactor, readFile,
        shouldStop: () => this.stopRequested,
        onSample: (s) => this.post({ type: 'sample', sample: s }),
      });
    } catch (e) {
      this.running = false;
      return fail(sessionRedactor.redact((e as Error).message));
    }
    this.running = false;
    this.post({ type: 'report', report: { ...report, topErrors: report.topErrors.map((x) => ({ ...x, reason: sessionRedactor.redact(x.reason) })) } });
  }

  private html(): string {
    const w = this.panel.webview;
    const n = nonce();
    const u = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', f));
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${loadCsp(w.cspSource, n)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${u('base.css')}"><link rel="stylesheet" href="${u('load.css')}"><title>Load test</title></head>
<body><div id="app"></div><script nonce="${n}" src="${u('load.js')}"></script></body></html>`;
  }
}
