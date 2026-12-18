/**
 * Sidebar "Environments" view: environments (active marked), their variables
 * by source, shared .env variables, and add/edit/delete flows. Plain values go
 * to environments.json; secrets go to .env.<environment> or .env (git-ignored).
 * Secret values are never shown in the tree.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { addEnvironment, checkEnvName, checkEnvRename, checkVarName, deleteEnvVar, dotenvVars, gitignoreCovers, removeDotenv, removeEnvironment, renameEnvironment as renameEnvFile, setEnvVar, upsertDotenv, variableRows, VarSource } from '../model/envEdit';
import { ENV_FILE } from '../model/environments';
import { looksSecret } from '../model/variables';
import { EnvManager } from './env';

export type EnvNode =
  | { kind: 'env'; name: string }
  | { kind: 'shared' }
  | { kind: 'var'; env?: string; name: string; source: VarSource; shadowed: boolean }
  | { kind: 'error'; message: string };

type Storage = { source: VarSource; env?: string };

function preview(v: string): string {
  const one = v.replace(/\s+/g, ' ');
  return one.length > 40 ? one.slice(0, 40) + '…' : one;
}

export class EnvTree implements vscode.TreeDataProvider<EnvNode> {
  private readonly emitter = new vscode.EventEmitter<EnvNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private env: EnvManager) {
    env.onDidChange(() => this.emitter.fire(undefined));
  }

  refresh(): void {
    this.emitter.fire(undefined);
  }

  private fileLabel(source: VarSource, env?: string): string {
    return source === 'environment' ? ENV_FILE : source === 'dotenv' ? '.env' : this.env.dotenvNameFor(env ?? '');
  }

  getChildren(el?: EnvNode): EnvNode[] {
    if (!this.env.root) return [];
    if (!el) {
      const { file, error } = this.env.readEnvFile();
      const out: EnvNode[] = [];
      if (error) out.push({ kind: 'error', message: error });
      for (const name of Object.keys(file.environments)) out.push({ kind: 'env', name });
      out.push({ kind: 'shared' });
      return out;
    }
    if (el.kind === 'env') {
      const envVars = this.env.readEnvFile().file.environments[el.name] ?? {};
      const active = dotenvVars(this.env.readDotenvText(this.env.dotenvNameFor(el.name)));
      return variableRows(envVars, active, {}).map((r) => ({ kind: 'var', env: el.name, ...r }));
    }
    if (el.kind === 'shared') {
      return variableRows({}, {}, dotenvVars(this.env.readDotenvText('.env'))).map((r) => ({ kind: 'var', ...r }));
    }
    return [];
  }

  getTreeItem(el: EnvNode): vscode.TreeItem {
    if (el.kind === 'error') {
      const it = new vscode.TreeItem(el.message);
      it.iconPath = new vscode.ThemeIcon('warning');
      it.command = { command: 'plainwire.openEnvironments', title: 'Open environments.json' };
      return it;
    }
    if (el.kind === 'env') {
      const active = this.env.active === el.name;
      const it = new vscode.TreeItem(el.name, active ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
      it.id = `env:${el.name}:${active ? 1 : 0}`;
      it.contextValue = active ? 'environment.active' : 'environment';
      it.description = active ? 'active' : undefined;
      it.iconPath = new vscode.ThemeIcon(active ? 'pass-filled' : 'circle-large-outline');
      it.tooltip = `${el.name}${active ? ' (active)' : ''}\nPlain values: ${ENV_FILE}\nSecrets: ${this.env.dotenvNameFor(el.name)} (workspace root)`;
      return it;
    }
    if (el.kind === 'shared') {
      const it = new vscode.TreeItem('Shared (.env)', vscode.TreeItemCollapsibleState.Collapsed);
      it.id = 'env:shared';
      it.contextValue = 'environment.shared';
      it.iconPath = new vscode.ThemeIcon('lock');
      it.tooltip = 'Variables in .env at the workspace root: used by every environment, after the environment\'s own values.';
      return it;
    }
    const secret = el.source !== 'environment' || looksSecret(el.name);
    const it = new vscode.TreeItem(el.name);
    it.id = `var:${el.env ?? ''}:${el.source}:${el.name}`;
    it.contextValue = 'variable';
    const where = this.fileLabel(el.source, el.env);
    let value = '';
    if (!secret) value = this.env.readEnvFile().file.environments[el.env ?? '']?.[el.name] ?? '';
    it.description = `${secret ? '••••••' : preview(value)}  ${where}${el.shadowed ? ' (overridden)' : ''}`;
    it.iconPath = new vscode.ThemeIcon(secret ? 'key' : 'symbol-variable');
    it.tooltip = `{{${el.name}}} from ${where}${secret ? ' (secret, value hidden)' : ''}${el.shadowed ? '\nOverridden by an earlier source (lookup order: .env.<env>, environments.json, .env).' : ''}`;
    it.command = { command: 'plainwire.env.editVariable', title: 'Edit Variable', arguments: [el] };
    return it;
  }
}

/** Storage choices for a variable in environment `env` (or none). */
function storageItems(env: EnvManager, envName: string | undefined, secretFirst: boolean, current?: Storage) {
  type It = vscode.QuickPickItem & { st: Storage };
  const items: It[] = [];
  if (envName) {
    items.push({ label: '$(symbol-variable) Plain value', description: `${ENV_FILE} ("${envName}")`, detail: 'Committed with your requests. For base URLs, IDs, non-secret settings.', st: { source: 'environment', env: envName } });
    items.push({ label: '$(key) Secret for this environment', description: env.dotenvNameFor(envName), detail: 'Workspace root, keep it out of git. For tokens, passwords, API keys.', st: { source: 'dotenvActive', env: envName } });
  }
  items.push({ label: '$(lock) Shared secret', description: '.env', detail: 'Workspace root, used by every environment. Keep it out of git.', st: { source: 'dotenv' } });
  const isCur = (i: It) => current && i.st.source === current.source && i.st.env === current.env;
  for (const i of items) if (isCur(i)) i.description += ' (current)';
  if (secretFirst) items.sort((a, b) => (a.st.source === 'environment' ? 1 : 0) - (b.st.source === 'environment' ? 1 : 0));
  return items;
}

function readValue(env: EnvManager, st: Storage, name: string): string | undefined {
  if (st.source === 'environment') return env.readEnvFile().file.environments[st.env ?? '']?.[name];
  const file = st.source === 'dotenv' ? '.env' : env.dotenvNameFor(st.env ?? '');
  return dotenvVars(env.readDotenvText(file))[name];
}

function writeValue(env: EnvManager, st: Storage, name: string, value: string): string {
  if (st.source === 'environment') {
    env.writeEnvFile(setEnvVar(env.readEnvFile().file, st.env!, name, value));
    return ENV_FILE;
  }
  const file = st.source === 'dotenv' ? '.env' : env.dotenvNameFor(st.env ?? '');
  env.writeDotenvText(file, upsertDotenv(env.readDotenvText(file) ?? '', name, value));
  return file;
}

function removeValue(env: EnvManager, st: Storage, name: string): void {
  if (st.source === 'environment') {
    env.writeEnvFile(deleteEnvVar(env.readEnvFile().file, st.env!, name));
    return;
  }
  const file = st.source === 'dotenv' ? '.env' : env.dotenvNameFor(st.env ?? '');
  const text = env.readDotenvText(file);
  if (text !== undefined) env.writeDotenvText(file, removeDotenv(text, name));
}

async function offerGitignore(env: EnvManager, file: string): Promise<void> {
  const root = env.root;
  if (!root || file === ENV_FILE) return;
  const gi = path.join(root, '.gitignore');
  const text = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : undefined;
  if (gitignoreCovers(text, file)) return;
  const add = 'Add .env* to .gitignore';
  const pick = await vscode.window.showWarningMessage(`${file} holds secrets but is not in .gitignore.`, add);
  if (pick !== add) return;
  const sep = text && !text.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(gi, (text ?? '') + sep + '# Plainwire secrets\n.env\n.env.*\n', 'utf8');
}

export async function createEnvironment(env: EnvManager): Promise<string | undefined> {
  const { file, error } = env.readEnvFile();
  if (error) {
    void vscode.window.showErrorMessage(`Fix ${ENV_FILE} first; it could not be parsed, so it was not overwritten.`);
    await env.openFile();
    return undefined;
  }
  const name = (await vscode.window.showInputBox({ title: 'New environment (1/2)', prompt: 'Environment name', placeHolder: 'dev, staging, prod', validateInput: (v) => checkEnvName(v, file) }))?.trim();
  if (!name) return undefined;
  const baseUrl = await vscode.window.showInputBox({ title: `New environment "${name}" (2/2)`, prompt: 'Base URL, used in requests as {{baseUrl}}. Leave empty to skip.', placeHolder: 'https://api.example.com', value: 'http://localhost:3000' });
  if (baseUrl === undefined) return undefined;
  try {
    env.writeEnvFile(addEnvironment(file, name, baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}));
  } catch (e) {
    void vscode.window.showErrorMessage((e as Error).message);
    return undefined;
  }
  await env.setActive(name);
  return name;
}

/**
 * Add (or set) a variable. `name` and `envName` pre-fill the flow (from an
 * unresolved {{var}} in the editor). Returns true when something was written.
 */
export async function addVariable(env: EnvManager, opts: { name?: string; envName?: string } = {}): Promise<boolean> {
  if (!env.root) {
    void vscode.window.showWarningMessage('Open a folder first.');
    return false;
  }
  let envName = opts.envName ?? env.active;
  const { file } = env.readEnvFile();
  if (envName && !Object.hasOwn(file.environments, envName)) envName = undefined;
  if (!envName) {
    type It = vscode.QuickPickItem & { v?: string; create?: boolean };
    const items: It[] = [
      ...Object.keys(file.environments).map((n) => ({ label: n, v: n })),
      { label: '$(add) Create environment...', create: true },
      { label: '$(lock) No environment: shared .env only', v: '' },
    ];
    const pick = await vscode.window.showQuickPick(items, { title: 'Add variable: which environment?', placeHolder: 'No active environment' });
    if (!pick) return false;
    if (pick.create) {
      envName = await createEnvironment(env);
      if (!envName) return false;
    } else envName = pick.v || undefined;
  }
  const name = (await vscode.window.showInputBox({ title: `Add variable${envName ? ` to "${envName}"` : ''}`, prompt: 'Variable name, used as {{name}}', value: opts.name ?? '', validateInput: (v) => checkVarName(v.trim()) }))?.trim();
  if (!name) return false;
  const secretish = looksSecret(name);
  const st = await vscode.window.showQuickPick(storageItems(env, envName, secretish), { title: `Where should {{${name}}} be stored?` });
  if (!st) return false;
  const existing = readValue(env, st.st, name);
  const value = await vscode.window.showInputBox({ title: `Value for {{${name}}}`, prompt: st.st.source === 'environment' ? `Saved in ${ENV_FILE} (committed)` : 'Saved in a git-ignored .env file', value: existing ?? '', password: st.st.source !== 'environment' || secretish });
  if (value === undefined) return false;
  try {
    const where = writeValue(env, st.st, name, value);
    void vscode.window.setStatusBarMessage(`Plainwire: {{${name}}} saved in ${where}`, 4000);
    await offerGitignore(env, where);
    return true;
  } catch (e) {
    void vscode.window.showErrorMessage(`Could not save {{${name}}}: ${(e as Error).message}`);
    return false;
  }
}

export async function editVariable(env: EnvManager, node: EnvNode): Promise<void> {
  if (node?.kind !== 'var') return;
  const cur: Storage = { source: node.source, env: node.env };
  const old = readValue(env, cur, node.name) ?? '';
  const secret = node.source !== 'environment' || looksSecret(node.name);
  const value = await vscode.window.showInputBox({ title: `Edit {{${node.name}}}`, prompt: `Stored in ${node.source === 'environment' ? ENV_FILE : node.source === 'dotenv' ? '.env' : env.dotenvNameFor(node.env ?? '')}`, value: old, password: secret });
  if (value === undefined) return;
  try {
    writeValue(env, cur, node.name, value);
  } catch (e) {
    void vscode.window.showErrorMessage((e as Error).message);
  }
}

/** Move a variable between environments.json and a .env file (the secret toggle). */
export async function moveVariable(env: EnvManager, node: EnvNode): Promise<void> {
  if (node?.kind !== 'var') return;
  const cur: Storage = { source: node.source, env: node.env };
  const pick = await vscode.window.showQuickPick(storageItems(env, node.env ?? env.active, false, cur).filter((i) => !(i.st.source === cur.source && i.st.env === cur.env)), { title: `Move {{${node.name}}} to` });
  if (!pick) return;
  const value = readValue(env, cur, node.name) ?? '';
  try {
    const where = writeValue(env, pick.st, node.name, value);
    removeValue(env, cur, node.name);
    await offerGitignore(env, where);
  } catch (e) {
    void vscode.window.showErrorMessage((e as Error).message);
  }
}

export async function deleteVariable(env: EnvManager, node: EnvNode): Promise<void> {
  if (node?.kind !== 'var') return;
  const ok = await vscode.window.showWarningMessage(`Delete {{${node.name}}}${node.env ? ` from "${node.env}"` : ' from .env'}?`, { modal: true }, 'Delete');
  if (ok !== 'Delete') return;
  try {
    removeValue(env, { source: node.source, env: node.env }, node.name);
  } catch (e) {
    void vscode.window.showErrorMessage((e as Error).message);
  }
}

export async function deleteEnvironment(env: EnvManager, node: EnvNode): Promise<void> {
  if (node?.kind !== 'env') return;
  const ok = await vscode.window.showWarningMessage(`Delete environment "${node.name}" from ${ENV_FILE}? Its secrets file ${env.dotenvNameFor(node.name)} is not touched.`, { modal: true }, 'Delete');
  if (ok !== 'Delete') return;
  try {
    env.writeEnvFile(removeEnvironment(env.readEnvFile().file, node.name));
    if (env.active === node.name) await env.setActive(undefined);
  } catch (e) {
    void vscode.window.showErrorMessage((e as Error).message);
  }
}

/**
 * Rename an environment: updates its key in environments.json (position and
 * variables kept), the active environment follows, captured values follow,
 * and the per-environment secrets file .env.<name> is offered a rename.
 * Returns the new name when something was renamed.
 */
export async function renameEnvironment(env: EnvManager, node?: EnvNode): Promise<string | undefined> {
  let from = node?.kind === 'env' ? node.name : undefined;
  const { file, error } = env.readEnvFile();
  if (error) {
    void vscode.window.showErrorMessage(`Fix ${ENV_FILE} first; it could not be parsed, so it was not overwritten.`);
    return undefined;
  }
  if (!from) {
    const names = Object.keys(file.environments);
    if (!names.length) {
      void vscode.window.showInformationMessage('No environments to rename.');
      return undefined;
    }
    from = (await vscode.window.showQuickPick(names.map((n) => ({ label: n, description: n === env.active ? 'active' : undefined })), { title: 'Rename environment' }))?.label;
    if (!from) return undefined;
  }
  const old = from;
  const to = (await vscode.window.showInputBox({ title: `Rename environment "${old}"`, prompt: 'New name', value: old, valueSelection: [0, old.length], validateInput: (v) => checkEnvRename(v, old, file) }))?.trim();
  if (!to || to === old) return undefined;
  const wasActive = env.active === old;
  try {
    // Re-read: the file may have changed while the input box was open.
    const cur = env.readEnvFile();
    if (cur.error) throw new Error(`${ENV_FILE} could not be parsed; fix it first (it was not overwritten).`);
    env.writeEnvFile(renameEnvFile(cur.file, old, to));
  } catch (e) {
    void vscode.window.showErrorMessage(`Could not rename "${old}": ${(e as Error).message}`);
    return undefined;
  }
  env.renameCaptured(old, to);
  if (wasActive) await env.setActive(to);
  await offerDotenvRename(env, old, to);
  void vscode.window.setStatusBarMessage(`Plainwire: environment "${old}" renamed to "${to}"`, 4000);
  return to;
}

async function offerDotenvRename(env: EnvManager, from: string, to: string): Promise<void> {
  const a = env.dotenvNameFor(from);
  const b = env.dotenvNameFor(to);
  if (a === b || env.readDotenvText(a) === undefined) return;
  if (env.readDotenvText(b) !== undefined) {
    void vscode.window.showWarningMessage(`Secrets for "${to}" now come from ${b}, which already exists. ${a} was left as is; merge it by hand if needed.`);
    return;
  }
  const yes = `Rename to ${b}`;
  const pick = await vscode.window.showInformationMessage(`"${to}" reads its secrets from ${b}. Rename ${a} to ${b}?`, yes, 'Keep');
  if (pick !== yes) return;
  try {
    env.renameDotenv(a, b);
  } catch (e) {
    void vscode.window.showErrorMessage(`Could not rename ${a}: ${(e as Error).message}`);
  }
}
