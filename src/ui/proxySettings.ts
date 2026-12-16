/**
 * Proxy settings for the extension host (docs/PROXY.md). The proxy URL lives in
 * user settings (application scope: a shared workspace cannot redirect your
 * traffic); the username and password live in VS Code SecretStorage.
 */
import * as vscode from 'vscode';
import { ProxyConfig, setProxyConfig, proxySecrets, redactProxyUrl } from '../http/proxy';
import { sessionRedactor } from '../security/redact';

const SECRET = 'plainwire.proxy.credentials';

export async function readProxyConfig(secrets: vscode.SecretStorage): Promise<ProxyConfig> {
  const c = vscode.workspace.getConfiguration('plainwire');
  const fromEnv = c.get<boolean>('proxyFromEnvironment', true);
  const http = vscode.workspace.getConfiguration('http');
  const own = (c.get<string>('proxy', '') ?? '').trim();
  const vsc = fromEnv ? (http.get<string>('proxy', '') ?? '').trim() : '';
  const bypass = [...(c.get<string[]>('proxyBypass', []) ?? []), ...(fromEnv ? http.get<string[]>('noProxy', []) ?? [] : [])];
  const cfg: ProxyConfig = { url: own || vsc || undefined, bypass, useEnv: fromEnv };
  try {
    const raw = await secrets.get(SECRET);
    if (raw) { const v = JSON.parse(raw) as { username?: string; password?: string }; cfg.username = v.username; cfg.password = v.password; }
  } catch { /* unreadable: no stored credentials */ }
  sessionRedactor.add(...proxySecrets(cfg));
  return cfg;
}

export function initProxy(ctx: vscode.ExtensionContext, out: vscode.OutputChannel): void {
  const apply = async () => {
    const cfg = await readProxyConfig(ctx.secrets);
    setProxyConfig(cfg);
    if (cfg.url) out.appendLine(`Proxy: ${redactProxyUrl(cfg.url)}${cfg.username ? ' (stored credentials)' : ''}`);
  };
  void apply();
  ctx.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('plainwire.proxy') || e.affectsConfiguration('plainwire.proxyBypass') || e.affectsConfiguration('plainwire.proxyFromEnvironment') || e.affectsConfiguration('http.proxy') || e.affectsConfiguration('http.noProxy')) void apply();
    }),
    ctx.secrets.onDidChange((e) => { if (e.key === SECRET) void apply(); }),
    vscode.commands.registerCommand('plainwire.openProxySettings', async () => {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'plainwire.proxy');
    }),
    vscode.commands.registerCommand('plainwire.setProxyCredentials', async () => {
      const username = await vscode.window.showInputBox({ title: 'Proxy username', prompt: 'Stored in VS Code SecretStorage, never in settings or request files.', ignoreFocusOut: true });
      if (username === undefined) return;
      const password = await vscode.window.showInputBox({ title: 'Proxy password', password: true, ignoreFocusOut: true });
      if (password === undefined) return;
      await ctx.secrets.store(SECRET, JSON.stringify({ username, password }));
      void vscode.window.showInformationMessage('Plainwire: proxy credentials saved in SecretStorage.');
    }),
    vscode.commands.registerCommand('plainwire.clearProxyCredentials', async () => {
      await ctx.secrets.delete(SECRET);
      void vscode.window.showInformationMessage('Plainwire: proxy credentials removed.');
    }),
  );
}
