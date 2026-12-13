import * as fs from 'node:fs';
import * as path from 'node:path';
import { assertSafeTarget } from '../model/safefs';
import * as vscode from 'vscode';
import { emptyEnvironments, ENV_FILE, EnvironmentsFile, parseEnvironments, resolveVarMaps, serializeEnvironments } from '../model/environments';
import { slugify } from '../model/schema';
import { parseDotenv, VarMap } from '../model/variables';

const ACTIVE_KEY = 'plainwire.activeEnvironment';

/** Environments + .env handling. Values are never logged or shown in bulk. */
export class EnvManager implements vscode.Disposable {
  private status: vscode.StatusBarItem;
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  constructor(private ctx: vscode.ExtensionContext, private paths: () => { root: string; apiDir: string } | undefined) {
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    this.status.command = 'plainwire.switchEnvironment';
    this.status.tooltip = 'Plainwire: switch environment';
    this.refreshStatus();
    this.status.show();
  }

  get active(): string | undefined {
    return this.ctx.workspaceState.get<string>(ACTIVE_KEY);
  }

  async setActive(name: string | undefined): Promise<void> {
    await this.ctx.workspaceState.update(ACTIVE_KEY, name);
    this.refreshStatus();
    this.emitter.fire();
  }

  refreshStatus(): void {
    this.status.text = `$(server-environment) ${this.active ?? 'No Environment'}`;
  }

  notifyChanged(): void {
    this.refreshStatus();
    this.emitter.fire();
  }

  envFilePath(): string | undefined {
    const p = this.paths();
    return p ? path.join(p.apiDir, ENV_FILE) : undefined;
  }

  readEnvFile(): { file: EnvironmentsFile; error?: string } {
    const f = this.envFilePath();
    if (!f || !fs.existsSync(f)) return { file: emptyEnvironments() };
    try {
      return { file: parseEnvironments(fs.readFileSync(f, 'utf8')) };
    } catch (e) {
      return { file: emptyEnvironments(), error: `${ENV_FILE}: ${(e as Error).message}` };
    }
  }

  private readDotenv(name: string): VarMap | undefined {
    const p = this.paths();
    if (!p) return undefined;
    const f = path.join(p.root, name);
    if (!fs.existsSync(f)) return undefined;
    try {
      return parseDotenv(fs.readFileSync(f, 'utf8'));
    } catch {
      return undefined;
    }
  }

  varMaps(): VarMap[] {
    const active = this.active;
    return resolveVarMaps({
      envFile: this.readEnvFile().file,
      active,
      dotenv: this.readDotenv('.env'),
      dotenvActive: active ? this.readDotenv(`.env.${slugify(active)}`) ?? (/^[A-Za-z0-9_.-]+$/.test(active) && !active.includes('..') ? this.readDotenv(`.env.${active}`) : undefined) : undefined,
    });
  }

  async pick(): Promise<void> {
    const { file, error } = this.readEnvFile();
    if (error) void vscode.window.showWarningMessage(error);
    const envBroken = !!error;
    const names = Object.keys(file.environments);
    type Item = vscode.QuickPickItem & { value?: string; action?: 'none' | 'create' | 'edit' };
    const items: Item[] = names.map((n) => ({ label: n, value: n, description: n === this.active ? 'active' : undefined }));
    items.push({ label: '$(circle-slash) No Environment', action: 'none' });
    items.push({ label: '$(add) Create Environment...', action: 'create' });
    items.push({ label: '$(edit) Edit environments.json', action: 'edit' });
    const pick = await vscode.window.showQuickPick(items, { placeHolder: `Active: ${this.active ?? 'none'}` });
    if (!pick) return;
    if (pick.action === 'none') return this.setActive(undefined);
    if (pick.action === 'edit') return this.openFile();
    if (pick.action === 'create') {
      const name = await vscode.window.showInputBox({ prompt: 'Environment name', placeHolder: 'dev' });
      if (!name) return;
      const f = this.envFilePath();
      if (!f) return;
      if (envBroken) {
        void vscode.window.showErrorMessage(`Fix ${ENV_FILE} first; it could not be parsed, so it was not overwritten.`);
        return this.openFile();
      }
      const p = this.paths();
      if (p) assertSafeTarget(p.root, f);
      if (!file.environments[name]) file.environments[name] = {};
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, serializeEnvironments(file), 'utf8');
      await this.setActive(name);
      return this.openFile();
    }
    return this.setActive(pick.value);
  }

  async openFile(): Promise<void> {
    const f = this.envFilePath();
    if (!f) {
      void vscode.window.showWarningMessage('Open a folder first.');
      return;
    }
    if (!fs.existsSync(f)) {
      const init = emptyEnvironments();
      init.environments.dev = { baseUrl: 'http://localhost:3000' };
      const p = this.paths();
      if (p) assertSafeTarget(p.root, f);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, serializeEnvironments(init), 'utf8');
    }
    await vscode.window.showTextDocument(vscode.Uri.file(f));
  }

  dispose(): void {
    this.status.dispose();
    this.emitter.dispose();
  }
}
