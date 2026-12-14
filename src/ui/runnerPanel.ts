import * as vscode from 'vscode';
import { RunResult, RunSummary } from '../runner/runner';
import { runnerDocument } from './runnerView';

/** Results panel for the collection runner. Static HTML, no scripts. */
export class RunnerPanel {
  private panel: vscode.WebviewPanel;
  private results: RunResult[] = [];
  private summary: RunSummary | undefined;

  constructor(private ctx: vscode.ExtensionContext, private title: string, private total: number, private env: string | undefined) {
    this.panel = vscode.window.createWebviewPanel('plainwire.runner', `Run: ${title}`, vscode.ViewColumn.Active, {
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
    const css = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', f)).toString();
    w.html = runnerDocument(
      { title: this.title, env: this.env, total: this.total, results: this.results, summary: this.summary },
      w.cspSource,
      [css('base.css'), css('runner.css')],
    );
  }
}
