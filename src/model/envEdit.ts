/**
 * Pure edits for the Environments view: environments.json variables and
 * .env files. Line-preserving for .env (comments and order are kept).
 * No I/O, no vscode import.
 */
import { EnvironmentsFile, UNSAFE_KEYS } from './environments';
import { parseDotenv, serializeDotenv, VarMap } from './variables';

/** Variable names usable as {{name}} and in .env files. */
export const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,199}$/;

export function checkVarName(name: string): string | undefined {
  if (!name) return 'Name is required';
  if (UNSAFE_KEYS.has(name)) return `"${name}" is reserved`;
  if (!VAR_NAME_RE.test(name)) return 'Use letters, digits, _ . - (start with a letter or _)';
  return undefined;
}

export function checkEnvName(name: string, file: EnvironmentsFile): string | undefined {
  const n = name.trim();
  if (!n) return 'Name is required';
  if (UNSAFE_KEYS.has(n)) return `"${n}" is reserved`;
  if (n.length > 80) return 'At most 80 characters';
  if (Object.hasOwn(file.environments, n)) return `"${n}" already exists`;
  return undefined;
}

/** Add an environment (no-op if it exists). Returns a new object. */
export function addEnvironment(file: EnvironmentsFile, name: string, vars: VarMap = {}): EnvironmentsFile {
  const out = structuredClone(file);
  if (!Object.hasOwn(out.environments, name)) out.environments[name] = { ...vars };
  return out;
}

/** Validate a new name for environment `from` (same name = unchanged, not an error). */
export function checkEnvRename(name: string, from: string, file: EnvironmentsFile): string | undefined {
  const n = name.trim();
  if (n === from) return undefined;
  if (!Object.hasOwn(file.environments, from)) return `"${from}" no longer exists`;
  return checkEnvName(n, file);
}

/**
 * Rename environment `from` to `to`, keeping its position among the other
 * environments and its variables as-is. Returns a new object.
 */
export function renameEnvironment(file: EnvironmentsFile, from: string, to: string): EnvironmentsFile {
  const name = to.trim();
  if (name === from) return structuredClone(file);
  const bad = checkEnvRename(name, from, file);
  if (bad) throw new Error(bad);
  const out = structuredClone(file);
  const envs: EnvironmentsFile['environments'] = {};
  for (const [k, v] of Object.entries(out.environments)) envs[k === from ? name : k] = v;
  out.environments = envs;
  return out;
}

export function removeEnvironment(file: EnvironmentsFile, name: string): EnvironmentsFile {
  const out = structuredClone(file);
  delete out.environments[name];
  return out;
}

export function setEnvVar(file: EnvironmentsFile, env: string, name: string, value: string): EnvironmentsFile {
  const bad = checkVarName(name);
  if (bad) throw new Error(bad);
  const out = structuredClone(file);
  if (!Object.hasOwn(out.environments, env)) out.environments[env] = {};
  out.environments[env][name] = value;
  return out;
}

export function deleteEnvVar(file: EnvironmentsFile, env: string, name: string): EnvironmentsFile {
  const out = structuredClone(file);
  if (Object.hasOwn(out.environments, env)) delete out.environments[env][name];
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Line of `name` in dotenv text: an assignment, or an import hint `# NAME=` with no value. */
function findLine(lines: string[], name: string): { i: number; hint: boolean } | undefined {
  const set = new RegExp(`^\\s*(export\\s+)?${esc(name)}\\s*=`);
  const hint = new RegExp(`^\\s*#\\s*${esc(name)}=\\s*$`);
  let found: { i: number; hint: boolean } | undefined;
  lines.forEach((l, i) => {
    if (set.test(l)) found = { i, hint: false }; // last assignment wins, like parseDotenv
  });
  if (found) return found;
  const h = lines.findIndex((l) => hint.test(l));
  return h >= 0 ? { i: h, hint: true } : undefined;
}

/**
 * Set `name` in dotenv text. Replaces the existing assignment in place (or an
 * import hint line `# NAME=`), else appends. Other lines are untouched.
 */
export function upsertDotenv(text: string, name: string, value: string): string {
  const bad = checkVarName(name);
  if (bad) throw new Error(bad);
  const line = serializeDotenv({ [name]: value }).replace(/\n$/, '');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text === '' ? [] : text.split(/\r?\n/);
  const trailing = lines.length > 0 && lines[lines.length - 1] === '';
  if (trailing) lines.pop();
  const f = findLine(lines, name);
  if (f) lines[f.i] = line;
  else lines.push(line);
  return lines.join(eol) + eol;
}

/** Remove every assignment of `name` from dotenv text. */
export function removeDotenv(text: string, name: string): string {
  const set = new RegExp(`^\\s*(export\\s+)?${esc(name)}\\s*=`);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  return lines.filter((l) => !set.test(l)).join(eol);
}

/** Read helper so callers do not import parseDotenv separately. */
export function dotenvVars(text: string | undefined): VarMap {
  return text ? parseDotenv(text) : {};
}

/** Where a variable lives, in lookup order (first wins). */
export type VarSource = 'dotenvActive' | 'environment' | 'dotenv';

export interface VarRow {
  name: string;
  source: VarSource;
  /** Overridden by an earlier source. */
  shadowed: boolean;
}

/** Rows for one environment in lookup order: .env.<env>, environments.json, .env. */
export function variableRows(envVars: VarMap, dotenvActive: VarMap, dotenv: VarMap): VarRow[] {
  const seen = new Set<string>();
  const rows: VarRow[] = [];
  const add = (m: VarMap, source: VarSource) => {
    for (const name of Object.keys(m).sort((a, b) => a.localeCompare(b))) {
      rows.push({ name, source, shadowed: seen.has(name) });
      seen.add(name);
    }
  };
  add(dotenvActive, 'dotenvActive');
  add(envVars, 'environment');
  add(dotenv, 'dotenv');
  return rows;
}

/**
 * Rough check that a root-level file (".env.dev") is ignored by a .gitignore:
 * matches exact names and simple globs (".env*", ".env.*", "*.env", "/.env").
 * Negations are honoured in order. Not a full gitignore engine.
 */
export function gitignoreCovers(gitignore: string | undefined, fileName: string): boolean {
  if (!gitignore) return false;
  let ignored = false;
  for (const raw of gitignore.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const neg = line.startsWith('!');
    const pat = (neg ? line.slice(1) : line).replace(/^\//, '').replace(/^\*\*\//, '');
    if (pat.includes('/')) continue;
    const re = new RegExp('^' + pat.split('*').map(esc).join('[^/]*') + '$');
    if (re.test(fileName)) ignored = !neg;
  }
  return ignored;
}
