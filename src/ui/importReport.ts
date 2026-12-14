import * as vscode from 'vscode';
import { importReportHtml, ImportReportInput } from './importReportView';

/** Read-only webview showing the result of an import. One panel, reused. */
export class ImportReportPanel {
  private static current: ImportReportPanel | undefined;
  private constructor(private readonly panel: vscode.WebviewPanel, private readonly ctx: vscode.ExtensionContext) {
    panel.onDidDispose(() => {
      if (ImportReportPanel.current === this) ImportReportPanel.current = undefined;
    });
  }

  static show(ctx: vscode.ExtensionContext, input: ImportReportInput): void {
    let p = ImportReportPanel.current;
    if (!p) {
      const panel = vscode.window.createWebviewPanel('plainwire.importReport', 'Import report', vscode.ViewColumn.Active, {
        enableScripts: false,
        localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')],
      });
      p = ImportReportPanel.current = new ImportReportPanel(panel, ctx);
    }
    p.render(input);
    p.panel.reveal();
  }

  private render(input: ImportReportInput): void {
    const w = this.panel.webview;
    const media = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', f)).toString();
    w.html = importReportHtml(input, { cspSource: w.cspSource, baseCss: media('base.css'), importCss: media('import.css') });
  }
}
