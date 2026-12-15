/**
 * Extension side of OAuth2 authorization code: opens the browser and keeps
 * refresh tokens in VS Code SecretStorage (never in workspace files).
 * Access tokens stay in the in-memory session cache.
 */
import * as vscode from 'vscode';
import type { ExecuteOptions, RefreshTokenStore } from '../auth/execute';

const PREFIX = 'plainwire.oauth2.refresh.';
const INDEX = 'plainwire.oauth2.refreshIndex';

export function refreshTokenStore(secrets: vscode.SecretStorage): RefreshTokenStore & { clear(): Promise<number> } {
  const index = async (): Promise<string[]> => {
    try {
      const v = JSON.parse((await secrets.get(INDEX)) ?? '[]');
      return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  return {
    get: (key) => Promise.resolve(secrets.get(PREFIX + key)),
    async set(key, token) {
      await secrets.store(PREFIX + key, token);
      const keys = await index();
      if (!keys.includes(key)) await secrets.store(INDEX, JSON.stringify([...keys, key]));
    },
    async delete(key) {
      await secrets.delete(PREFIX + key);
      await secrets.store(INDEX, JSON.stringify((await index()).filter((k) => k !== key)));
    },
    async clear() {
      const keys = await index();
      for (const k of keys) await secrets.delete(PREFIX + k);
      await secrets.delete(INDEX);
      return keys.length;
    },
  };
}

export function authCodeOptions(ctx: vscode.ExtensionContext): NonNullable<ExecuteOptions['authCode']> {
  return {
    refreshTokens: refreshTokenStore(ctx.secrets),
    openBrowser: async (url) => {
      void vscode.window.showInformationMessage('Plainwire: complete the OAuth2 sign-in in your browser. Waiting up to 5 minutes.');
      return vscode.env.openExternal(vscode.Uri.parse(url, true));
    },
  };
}
