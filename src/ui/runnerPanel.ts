import * as vscode from 'vscode';
import { RunResult, RunSummary } from '../runner/runner';
import { escapeHtml } from './util';

/** Results panel for the collection runner. Static HTML, no scripts. */
export class RunnerPanel {
  private panel: vscode.WebviewPanel;
  private results: RunResult[] = [];
  private summary: RunSummary | undefined;

  constructor(private ctx: vscode.ExtensionContext, private title: string, private total: number, private env: string | undefined) {
    this.panel = vscode.window.createWebviewPanel('localApiClient.runner', `Run: ${title}`, vscode.ViewColumn.Active, {
      enableScripts: false,
      localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')],
    });
    this.render();
  }

  get disposed(): boolean {
    return this.isDisposed;
  }
  private isDisposed = false;
  onDispose(cb: () => void): void {
    this.panel.onDidDispose(() => {
      this.isDisposed = true;
      cb();
    });
  }

  add(r: RunResult): void {
    this.results.push(r);
    this.render();
  }

  finish(s: RunSummary): void {
    this.summary = s;
    this.render();
  }

  private render(): void {
    if (this.isDisposed) return;
    const w = this.panel.webview;
    const css = w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'editor.css'));
    const rows = this.results
      .map(
        (r, i) => `<tr><td>${i + 1}</td><td class="${r.passed ? 'pass' : 'fail'}">${r.passed ? 'PASS' : 'FAIL'}</td>
<td>${escapeHtml(r.method)}</td><td>${escapeHtml(r.label)}</td><td>${r.status || '-'}</td><td>${escapeHtml(r.expected)}</td>
<td>${r.timeMs} ms</td><td>${escapeHtml(r.message ?? '')}</td></tr>`,
      )
      .join('');
    const s = this.summary;
    const head = s
      ? `<p><span class="pass">${s.passed} passed</span> - <span class="${s.failed ? 'fail' : 'muted'}">${s.failed} failed</span> - ${s.totalMs} ms${s.cancelled ? ' - cancelled' : ''}</p>`
      : `<p class="muted">Running ${this.results.length} / ${this.total}...</p>`;
    w.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource};">
<link rel="stylesheet" href="${css}"><title>Runner</title></head><body>
<h1 class="title">Collection run: ${escapeHtml(this.title)}</h1>
<p class="muted">Environment: ${escapeHtml(this.env ?? 'none')}. Pass = expected status (Settings tab) or any 2xx.</p>
${head}
<table class="run"><thead><tr><th>#</th><th>Result</th><th>Method</th><th>Request</th><th>Status</th><th>Expected</th><th>Time</th><th>Notes</th></tr></thead>
<tbody>${rows}</tbody></table></body></html>`;
  }
}
