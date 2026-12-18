import * as fs from 'node:fs';
import * as path from 'node:path';
import { assertSafeTarget } from '../model/safefs';
import * as vscode from 'vscode';
import { emptyEnvironments, ENV_FILE, EnvironmentsFile, parseEnvironments, resolveVarMaps, serializeEnvironments } from '../model/environments';
import { slugify } from '../model/schema';
import { DYNAMIC_VARS, parseDotenv, VarMap } from '../model/variables';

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
  /** Workspace folder root (where .env lives); file upload paths are relative to it. */
  get root(): string | undefined {
    return this.paths()?.root;
  }
  /** Requests folder (pre-run request paths are relative to it). */
  get apiDir(): string | undefined {
    return this.paths()?.apiDir;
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

  /** Write environments.json (refuses when the current file cannot be parsed). */
  writeEnvFile(file: EnvironmentsFile): void {
    const f = this.envFilePath();
    const p = this.paths();
    if (!f || !p) throw new Error('Open a folder first.');
    if (this.readEnvFile().error) throw new Error(`${ENV_FILE} could not be parsed; fix it first (it was not overwritten).`);
    assertSafeTarget(p.root, f);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, serializeEnvironments(file), 'utf8');
    this.notifyChanged();
  }

  /** File name of the per-environment secrets file (.env.<slug>). */
  dotenvNameFor(env: string): string {
    return `.env.${slugify(env)}`;
  }

  readDotenvText(name: string): string | undefined {
    const p = this.paths();
    if (!p) return undefined;
    const f = path.join(p.root, name);
    try {
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined;
    } catch {
      return undefined;
    }
  }

  /** Write a .env file at the workspace root (name must be .env or .env.<x>). */
  writeDotenvText(name: string, text: string): void {
    const p = this.paths();
    if (!p) throw new Error('Open a folder first.');
    if (!/^\.env(\.[A-Za-z0-9_.-]+)?$/.test(name) || name.includes('..')) throw new Error(`Refusing to write ${name}`);
    const f = path.join(p.root, name);
    assertSafeTarget(p.root, f);
    fs.writeFileSync(f, text, 'utf8');
    this.notifyChanged();
  }

  /**
   * Rename a root .env.<x> file (both names must be .env.<x>). Refuses when the
   * target exists or either path is unsafe; never overwrites.
   */
  renameDotenv(from: string, to: string): void {
    const p = this.paths();
    if (!p) throw new Error('Open a folder first.');
    for (const n of [from, to]) if (!/^\.env\.[A-Za-z0-9_.-]+$/.test(n) || n.includes('..')) throw new Error(`Refusing to rename ${n}`);
    const a = path.join(p.root, from);
    const b = path.join(p.root, to);
    assertSafeTarget(p.root, a);
    assertSafeTarget(p.root, b);
    if (fs.existsSync(b)) throw new Error(`${to} already exists; it was not overwritten.`);
    fs.renameSync(a, b);
    this.notifyChanged();
  }

  /** Move in-memory captured variables to a renamed environment. */
  renameCaptured(from: string, to: string): void {
    const m = this.captured.get(from);
    if (!m) return;
    this.captured.delete(from);
    this.captured.set(to, { ...(this.captured.get(to) ?? {}), ...m });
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

  /** Captured variables per environment ('' = no environment). Memory only, never written to disk. */
  private readonly captured = new Map<string, VarMap>();

  /** The live captured-variable map for the active environment. */
  capturedMap(): VarMap {
    const k = this.active ?? '';
    let m = this.captured.get(k);
    if (!m) this.captured.set(k, (m = {}));
    return m;
  }

  /** Drop captured variables (all environments). Returns how many were dropped. */
  clearCaptured(): number {
    let n = 0;
    for (const m of this.captured.values()) n += Object.keys(m).length;
    this.captured.clear();
    this.emitter.fire();
    return n;
  }

  /** Variable maps in resolution order: captured values first, then .env.<active>, environments.json, .env. */
  varMaps(): VarMap[] {
    return [this.capturedMap(), ...this.fileVarMaps()];
  }

  fileVarMaps(): VarMap[] {
    const active = this.active;
    // DYNAMIC_VARS last: {{$uuid}} etc. resolve on send; a user variable of the same name wins.
    return [...resolveVarMaps({
      envFile: this.readEnvFile().file,
      active,
      dotenv: this.readDotenv('.env'),
      dotenvActive: active ? this.readDotenv(`.env.${slugify(active)}`) ?? (/^[A-Za-z0-9_.-]+$/.test(active) && !active.includes('..') ? this.readDotenv(`.env.${active}`) : undefined) : undefined,
    }), DYNAMIC_VARS];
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
      const name = (await vscode.window.showInputBox({ title: 'New environment (1/2)', prompt: 'Environment name', placeHolder: 'dev, staging, prod',
        validateInput: (v) => (!v.trim() ? 'Name is required' : file.environments[v.trim()] ? `"${v.trim()}" already exists` : undefined) }))?.trim();
      if (!name) return;
      const baseUrl = await vscode.window.showInputBox({ title: `New environment "${name}" (2/2)`, prompt: 'Base URL, used in requests as {{baseUrl}}. Leave empty to skip.',
        placeHolder: 'https://api.example.com', value: 'http://localhost:3000' });
      if (baseUrl === undefined) return;
      const f = this.envFilePath();
      if (!f) return;
      if (envBroken) {
        void vscode.window.showErrorMessage(`Fix ${ENV_FILE} first; it could not be parsed, so it was not overwritten.`);
        return this.openFile();
      }
      const p = this.paths();
      if (p) assertSafeTarget(p.root, f);
      if (!file.environments[name]) file.environments[name] = baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {};
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, serializeEnvironments(file), 'utf8');
      await this.setActive(name);
      const secrets = `.env.${slugify(name)}`;
      const next = await vscode.window.showInformationMessage(
        `Environment "${name}" created and active.${baseUrl.trim() ? ' Use {{baseUrl}} in request URLs.' : ''} Non-secret values go in environments.json; tokens and passwords go in ${secrets} (git-ignore it).`,
        'Add variables', `Add secrets (${secrets})`);
      if (next === 'Add variables') return this.revealEnv(f, name);
      if (next?.startsWith('Add secrets') && p) return this.openSecrets(p.root, secrets, name);
      return;
    }
    return this.setActive(pick.value);
  }

  /** Open environments.json with the cursor on the given environment's entry. */
  private async revealEnv(f: string, name: string): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(f));
    const idx = doc.getText().indexOf(JSON.stringify(name) + ': ');
    const ed = await vscode.window.showTextDocument(doc);
    if (idx >= 0) {
      const pos = doc.positionAt(idx);
      ed.selection = new vscode.Selection(pos, pos);
      ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    }
  }

  /** Open (creating with a commented example if missing) the per-environment secrets file. */
  private async openSecrets(root: string, file: string, envName: string): Promise<void> {
    const f = path.join(root, file);
    assertSafeTarget(root, f);
    if (!fs.existsSync(f)) {
      fs.writeFileSync(f, `# Secrets for environment "${envName}". Keep this file out of git.\n# Reference them in requests as {{API_TOKEN}}.\n# API_TOKEN=\n`, { encoding: 'utf8', flag: 'wx' });
    }
    await vscode.window.showTextDocument(vscode.Uri.file(f));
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
