/**
 * Cookie jar persistence and the "Manage Cookies" UI.
 *
 * Storage: VS Code SecretStorage (OS keychain / encrypted store), one entry per
 * workspace folder + environment. Cookies never touch request, environment or
 * any other workspace file, so they cannot be committed. Values are never
 * logged and are masked in the UI until the user explicitly reveals one.
 */
import * as vscode from 'vscode';
import { Cookie, CookieJar, cookieKey } from '../http/cookies';

const NO_ENV = '(no environment)';

export class CookieStore {
  private jars = new Map<string, CookieJar>();
  private timers = new Map<string, NodeJS.Timeout>();

  constructor(private secrets: vscode.SecretStorage) {}

  private key(env: string | undefined): string {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? 'no-workspace';
    return `plainwire.cookies\u0000${ws}\u0000${env ?? NO_ENV}`;
  }

  async jar(env: string | undefined): Promise<CookieJar> {
    const k = this.key(env);
    let j = this.jars.get(k);
    if (j) return j;
    let initial: Cookie[] = [];
    try {
      const raw = await this.secrets.get(k);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) initial = parsed.filter((c): c is Cookie => !!c && typeof c === 'object' && typeof (c as Cookie).name === 'string' && typeof (c as Cookie).domain === 'string');
    } catch {
      initial = []; // unreadable store: start empty, never echo its content
    }
    j = this.jars.get(k) ?? new CookieJar(initial);
    this.jars.set(k, j);
    return j;
  }

  /** Persist soon (debounced). */
  changed(env: string | undefined): void {
    const k = this.key(env);
    clearTimeout(this.timers.get(k));
    this.timers.set(k, setTimeout(() => void this.flush(k), 300));
  }

  private async flush(k: string): Promise<void> {
    this.timers.delete(k);
    const j = this.jars.get(k);
    if (!j) return;
    if (j.size) await this.secrets.store(k, JSON.stringify(j.toJSON()));
    else await this.secrets.delete(k);
  }

  async flushAll(): Promise<void> {
    for (const [k, t] of this.timers) {
      clearTimeout(t);
      await this.flush(k);
    }
  }
}

function describe(c: Cookie): string {
  const flags = [c.hostOnly ? 'host-only' : `*.${c.domain}`, c.secure ? 'Secure' : '', c.httpOnly ? 'HttpOnly' : '', c.sameSite ? `SameSite=${c.sameSite}` : ''].filter(Boolean);
  const exp = c.expires === undefined ? 'session (kept until cleared)' : `expires ${new Date(c.expires).toLocaleString()}`;
  return `${flags.join(', ')} - ${exp}`;
}

interface Item extends vscode.QuickPickItem {
  key?: string;
  action?: 'clear';
}

/** Quick pick to view (masked, explicit reveal), edit, delete one, or clear all cookies of an environment. */
export async function manageCookies(store: CookieStore, env: string | undefined): Promise<void> {
  const jar = await store.jar(env);
  const revealed = new Set<string>();
  const qp = vscode.window.createQuickPick<Item>();
  qp.title = `Plainwire cookies - environment: ${env ?? NO_ENV}`;
  qp.placeholder = 'Values are masked. Use the eye button to reveal one, the pencil to edit, the trash to delete.';
  qp.matchOnDescription = true;
  const reveal: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('eye'), tooltip: 'Reveal / hide value' };
  const edit: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('edit'), tooltip: 'Edit value' };
  const del: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Delete cookie' };
  const refresh = () => {
    const cookies = jar.list();
    const items: Item[] = cookies.map((c) => {
      const k = cookieKey(c);
      return {
        key: k,
        label: `${c.name}=${revealed.has(k) ? c.value : '•••'}`,
        description: `${c.domain}${c.path}`,
        detail: describe(c),
        buttons: [reveal, edit, del],
      };
    });
    if (cookies.length) items.push({ label: '$(clear-all) Clear all cookies for this environment', action: 'clear', alwaysShow: true });
    else items.push({ label: 'No cookies stored for this environment yet.', detail: 'Cookies from Set-Cookie response headers are stored here and sent on matching requests.' });
    qp.items = items;
  };
  qp.onDidTriggerItemButton(async (e) => {
    const k = e.item.key;
    if (!k) return;
    if (e.button === reveal) {
      if (revealed.has(k)) revealed.delete(k);
      else revealed.add(k);
    } else if (e.button === del) {
      jar.remove(k);
      store.changed(env);
    } else if (e.button === edit) {
      const c = jar.list().find((x) => cookieKey(x) === k);
      if (!c) return;
      const v = await vscode.window.showInputBox({ title: `Edit value of ${c.name} (${c.domain}${c.path})`, value: c.value, password: true, ignoreFocusOut: true });
      if (v !== undefined) {
        jar.put({ ...c, value: v.replace(/[;\r\n]/g, '') });
        store.changed(env);
      }
      qp.show();
    }
    refresh();
  });
  qp.onDidAccept(async () => {
    const it = qp.selectedItems[0];
    if (it?.action === 'clear') {
      const ok = await vscode.window.showWarningMessage(`Delete all ${jar.size} cookie(s) for environment "${env ?? NO_ENV}"?`, { modal: true }, 'Clear all');
      if (ok === 'Clear all') {
        jar.clear();
        store.changed(env);
      }
      refresh();
      qp.show();
    }
  });
  qp.onDidHide(() => qp.dispose());
  refresh();
  qp.show();
}

let current: CookieStore | undefined;
/** Set up the process-wide store (called from activate). */
export function initCookieStore(secrets: vscode.SecretStorage): CookieStore {
  current = new CookieStore(secrets);
  return current;
}
/** The jar to use for a send, or undefined when cookies are disabled or the store is not initialised. */
export async function jarFor(env: string | undefined): Promise<{ jar: CookieJarT; changed: () => void } | undefined> {
  if (!current || !vscode.workspace.getConfiguration('plainwire').get<boolean>('cookies.enabled', true)) return undefined;
  const store = current;
  return { jar: await store.jar(env), changed: () => store.changed(env) };
}
export function cookieStore(): CookieStore | undefined {
  return current;
}
type CookieJarT = CookieJar;
