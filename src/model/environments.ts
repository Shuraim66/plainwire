/**
 * Environments file: `<requests folder>/environments.json`.
 *
 * {
 *   "kind": "environments",
 *   "version": 1,
 *   "environments": {
 *     "dev":  { "baseUrl": "http://localhost:3000" },
 *     "prod": { "baseUrl": "https://api.example.com" }
 *   }
 * }
 *
 * Secrets do NOT belong here. Put them in `.env` (shared by all environments)
 * or `.env.<environment>` at the workspace root. Lookup order for {{name}}:
 *   1. `.env.<active>`   2. environments.json[active]   3. `.env`
 * The active environment is stored per workspace in VS Code state, never in
 * a committed file.
 */
import { FormatError } from './schema';
import { VarMap } from './variables';

export const ENV_FILE = 'environments.json';

export interface EnvironmentsFile {
  kind: 'environments';
  version: number;
  environments: Record<string, VarMap>;
}

export function emptyEnvironments(): EnvironmentsFile {
  return { kind: 'environments', version: 1, environments: {} };
}

export function parseEnvironments(text: string): EnvironmentsFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new FormatError(`invalid JSON: ${(e as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null || (raw as Record<string, unknown>).kind !== 'environments') {
    throw new FormatError('not an environments file (missing "kind": "environments")');
  }
  const envs = (raw as Record<string, unknown>).environments;
  const out = emptyEnvironments();
  if (envs && typeof envs === 'object') {
    for (const [name, vars] of Object.entries(envs as Record<string, unknown>)) {
      if (!vars || typeof vars !== 'object' || UNSAFE_KEYS.has(name)) continue;
      const m: VarMap = {};
      for (const [k, v] of Object.entries(vars as Record<string, unknown>)) {
        if (UNSAFE_KEYS.has(k)) continue;
        m[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
      out.environments[name] = m;
    }
  }
  return out;
}

/** Keys that would hit Object.prototype semantics; never used as env or variable names. */
export const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function serializeEnvironments(f: EnvironmentsFile): string {
  return JSON.stringify({ kind: 'environments', version: 1, environments: f.environments }, null, 2) + '\n';
}

/** Build the ordered list of variable maps used for substitution. */
export function resolveVarMaps(opts: {
  envFile?: EnvironmentsFile;
  active?: string;
  dotenv?: VarMap;
  dotenvActive?: VarMap;
}): VarMap[] {
  const maps: VarMap[] = [];
  if (opts.dotenvActive) maps.push(opts.dotenvActive);
  if (opts.active && opts.envFile && Object.hasOwn(opts.envFile.environments, opts.active)) maps.push(opts.envFile.environments[opts.active]);
  if (opts.dotenv) maps.push(opts.dotenv);
  return maps;
}

/**
 * Does a change to `file` affect variable resolution? True for
 * `<apiDir>/environments.json` and for `.env` / `.env.<name>` at the workspace root.
 */
export function isVariableSource(root: string, apiDir: string, file: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const f = norm(file);
  if (f === `${norm(apiDir)}/${ENV_FILE}`) return true;
  const slash = f.lastIndexOf('/');
  return f.slice(0, slash) === norm(root) && /^\.env(\.[^/]+)?$/.test(f.slice(slash + 1));
}
