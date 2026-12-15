import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { importReportHtml, ImportReportInput } from './importReportView';

/**
 * Import preview and report webview. One panel, reused. The report has no scripts;
 * the preview runs one nonce'd script that only posts "import" or "cancel".
 */
export class ImportReportPanel {
  private static current: ImportReportPanel | undefined;
  private pending: ((ok: boolean) => void) | undefined;
  private constructor(private readonly panel: vscode.WebviewPanel, private readonly ctx: vscode.ExtensionContext) {
    panel.onDidDispose(() => {
      this.settle(false);
      if (ImportReportPanel.current === this) ImportReportPanel.current = undefined;
    });
    panel.webview.onDidReceiveMessage((m: unknown) => {
      const t = typeof m === 'object' && m !== null ? (m as { type?: unknown }).type : undefined;
      if (t === 'import') this.settle(true);
      else if (t === 'cancel') this.settle(false);
    });
  }

  private settle(ok: boolean): void {
    const p = this.pending;
    this.pending = undefined;
    p?.(ok);
  }

  private static panelFor(ctx: vscode.ExtensionContext, title: string): ImportReportPanel {
    let p = ImportReportPanel.current;
    if (!p) {
      const panel = vscode.window.createWebviewPanel('plainwire.importReport', title, vscode.ViewColumn.Active, {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')],
      });
      p = ImportReportPanel.current = new ImportReportPanel(panel, ctx);
    }
    p.panel.title = title;
    return p;
  }

  static show(ctx: vscode.ExtensionContext, input: ImportReportInput): void {
    const p = ImportReportPanel.panelFor(ctx, 'Import report');
    p.settle(false);
    p.render({ ...input, preview: false });
    p.panel.reveal();
  }

  /** Show the dry-run plan. Resolves true only when the user presses Import. */
  static preview(ctx: vscode.ExtensionContext, input: ImportReportInput): Promise<boolean> {
    const p = ImportReportPanel.panelFor(ctx, 'Import preview');
    p.settle(false);
    const done = new Promise<boolean>((resolve) => (p.pending = resolve));
    p.render({ ...input, preview: true });
    p.panel.reveal();
    return done;
  }

  private render(input: ImportReportInput): void {
    const w = this.panel.webview;
    const media = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', f)).toString();
    w.html = importReportHtml(input, { cspSource: w.cspSource, baseCss: media('base.css'), importCss: media('import.css'), nonce: input.preview ? randomBytes(16).toString('base64') : undefined });
  }
}
