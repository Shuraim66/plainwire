/**
 * Write an ImportResult into the workspace. Rules:
 *  - Never overwrite: new collection folders get unique names (-2, -3...).
 *  - Never touch the import source (we only ever read it).
 *  - Secrets never land in committed files: literal auth tokens/passwords,
 *    secret-looking header values and secret-looking environment variables
 *    are replaced with {{VARS}} and their values written to `.env` files
 *    (only new keys are appended; existing keys are left alone).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ApiRequest, slugify, uniqueName } from '../model/schema';
import { emptyEnvironments, ENV_FILE, EnvironmentsFile, parseEnvironments, serializeEnvironments } from '../model/environments';
import { looksSecret, parseDotenv, serializeDotenv, VarMap } from '../model/variables';
import { createFolder, createRequestFile } from '../model/store';
import { serializeRequest } from '../model/schema';
import { assertSafeTarget, safeWriteFile } from '../model/safefs';
import { stampBase } from './origin';
import { countFolders, countRequests, ImportFolder, ImportResult } from './types';

export interface WriteReport {
  collections: { name: string; dir: string; requests: number; folders: number }[];
  requests: number;
  environments: string[];
  secretsMoved: number;
  dotenvFiles: string[];
  warnings: string[];
  skipped: string[];
  /** Absolute paths of request files and environments.json written (for the import report). */
  files?: string[];
  /** Names (never values) of secrets moved out of committed files, grouped by target .env file. */
  secrets?: { file: string; environment?: string; keys: string[]; added: string[] }[];
  /** Environment variables whose values could not be read at the source (names only). */
  unreadable?: { environment: string; keys: string[] }[];
  /** Variables the user must fill in (commented `# KEY=` lines added to `.env`). */
  fillIn?: { file: string; keys: string[] };
  /** True when nothing was written (preview). Paths and names are what a real import would use now. */
  dryRun?: boolean;
  /** Names changed to avoid clobbering existing folders or environments. */
  renamed?: { kind: 'collection' | 'environment'; from: string; to: string }[];
  /** Total bytes of request files that would be / were written. */
  bytes?: number;
}

/**
 * File operations used by writeImport. The dry-run variant writes nothing and
 * tracks names it would have taken, so a preview lists the exact paths.
 */
export interface ImportOps {
  dry: boolean;
  folder(parent: string, name: string): string;
  request(dir: string, req: ApiRequest): { file: string; bytes: number };
  /** File text, or undefined when it does not exist. */
  read(file: string): string | undefined;
  write(root: string, file: string, data: string): void;
}
type Ops = ImportOps;

const diskRead = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);

function realOps(): Ops {
  return {
    dry: false,
    read: diskRead,
    write: (root, file, data) => safeWriteFile(root, file, data),
    folder: (parent, name) => createFolder(parent, name),
    request: (dir, req) => {
      const file = createRequestFile(dir, req.name, req);
      return { file, bytes: Buffer.byteLength(serializeRequest(req), 'utf8') };
    },
  };
}

/** Writes nothing; remembers planned names and file contents so later steps (and later sources) see them. */
export function dryImportOps(): ImportOps {
  const overlay = new Map<string, string>();
  const taken = new Map<string, Set<string>>();
  const namesIn = (dir: string) => {
    let t = taken.get(dir);
    if (!t) {
      try {
        t = new Set(fs.readdirSync(dir).map((n) => n.toLowerCase()));
      } catch {
        t = new Set();
      }
      taken.set(dir, t);
    }
    return t;
  };
  return {
    dry: true,
    read: (file) => (overlay.has(file) ? overlay.get(file) : diskRead(file)),
    write: (root, file, data) => {
      assertSafeTarget(root, file);
      overlay.set(file, data);
    },
    folder: (parent, name) => path.join(parent, uniqueName(slugify(name), namesIn(parent))),
    request: (dir, req) => ({ file: path.join(dir, uniqueName(slugify(req.name), namesIn(dir), '.json')), bytes: Buffer.byteLength(serializeRequest(req), 'utf8') }),
  };
}

const SECRET_HEADERS = /^(authorization|proxy-authorization|x-api-key|api-key|apikey|x-auth-token|cookie|x-access-token)$/i;
const isTemplate = (s: string) => /\{\{[^}]+\}\}/.test(s);

function envKey(...parts: string[]): string {
  return parts
    .join('_')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'SECRET';
}

export class SecretSink {
  readonly vars: VarMap = {};
  private byValue = new Map<string, string>();
  count = 0;
  constructor(private prefix: string) {}
  /** Returns a {{KEY}} placeholder for a literal secret value. */
  stash(hint: string, value: string): string {
    if (!value || isTemplate(value)) return value;
    let key = this.byValue.get(value);
    if (!key) {
      const base = envKey(this.prefix, hint);
      key = base;
      let n = 2;
      while (Object.prototype.hasOwnProperty.call(this.vars, key)) key = `${base}_${n++}`;
      this.vars[key] = value;
      this.byValue.set(value, key);
    }
    this.count++;
    return `{{${key}}}`;
  }
}

export function scrubRequest(req: ApiRequest, sink: SecretSink): void {
  const hint = slugify(req.name);
  if (req.auth.type === 'bearer') req.auth.token = sink.stash(`${hint}_token`, req.auth.token);
  if (req.auth.type === 'basic') req.auth.password = sink.stash(`${hint}_password`, req.auth.password);
  if (req.auth.type === 'digest' || req.auth.type === 'ntlm') req.auth.password = sink.stash(`${hint}_password`, req.auth.password);
  if (req.auth.type === 'awsv4') {
    req.auth.secretAccessKey = sink.stash(`${hint}_aws_secret_access_key`, req.auth.secretAccessKey);
    if (req.auth.sessionToken) req.auth.sessionToken = sink.stash(`${hint}_aws_session_token`, req.auth.sessionToken);
  }
  if (req.settings?.clientCert?.passphrase) req.settings.clientCert.passphrase = sink.stash(`${hint}_cert_passphrase`, req.settings.clientCert.passphrase);
  if (req.auth.type === 'oauth2') req.auth.clientSecret = sink.stash(`${hint}_client_secret`, req.auth.clientSecret);
  for (const h of req.headers) {
    if (SECRET_HEADERS.test(h.name) && h.value && !isTemplate(h.value)) {
      // keep a scheme prefix like "Bearer " readable
      const m = /^(Bearer|Basic|Token|Digest)\s+(.+)$/i.exec(h.value);
      h.value = m ? `${m[1]} ${sink.stash(`${hint}_${h.name}`, m[2])}` : sink.stash(`${hint}_${h.name}`, h.value);
    }
  }
}

export function scrubFolder(f: ImportFolder, sink: SecretSink): void {
  f.requests.forEach((r) => scrubRequest(r, sink));
  f.folders.forEach((c) => scrubFolder(c, sink));
}

function writeFolder(ops: Ops, dir: string, f: ImportFolder, report: WriteReport): void {
  f.requests.forEach((r, i) => {
    if (r.seq === undefined) r.seq = (i + 1) * 10;
    stampBase(r);
    const w = ops.request(dir, r);
    report.files!.push(w.file);
    report.bytes = (report.bytes ?? 0) + w.bytes;
  });
  for (const child of f.folders) writeFolder(ops, ops.folder(dir, child.name), child, report);
}



/** Append keys that don't already exist. Returns true if the file changed. */
export function appendDotenv(file: string, vars: VarMap, header: string, root = path.dirname(file), added?: string[], ops: Ops = realOps()): boolean {
  assertSafeTarget(root, file);
  const text = ops.read(file) ?? '';
  const existing: VarMap = text ? parseDotenv(text) : {};
  const fresh: VarMap = {};
  for (const [k, v] of Object.entries(vars)) if (!Object.hasOwn(existing, k)) fresh[k] = v;
  if (added) added.push(...Object.keys(fresh));
  if (Object.keys(fresh).length === 0) return false;
  const sep = text && !text.endsWith('\n') ? '\n' : '';
  ops.write(root, file, text + sep + (text ? '\n' : '') + serializeDotenv(fresh, header));
  return true;
}

/**
 * Write an import into the workspace, or with `dryRun` compute exactly what would be
 * written (paths, renames, .env keys) without touching the disk or the input.
 */
export function writeImport(result: ImportResult, workspaceRoot: string, apiDir: string, opts: { dryRun?: boolean; ops?: ImportOps } = {}): WriteReport {
  const ops = opts.ops ?? (opts.dryRun ? dryImportOps() : realOps());
  // Scrubbing and seq numbering mutate requests; a preview works on a copy.
  if (ops.dry) result = structuredClone(result);
  const report: WriteReport = {
    collections: [],
    requests: 0,
    environments: [],
    secretsMoved: 0,
    dotenvFiles: [],
    warnings: [...result.warnings],
    skipped: [...result.skipped],
    files: [],
    secrets: [],
    unreadable: [],
    renamed: [],
    bytes: 0,
  };
  if (ops.dry) report.dryRun = true;
  assertSafeTarget(workspaceRoot, path.join(apiDir, ENV_FILE));
  if (!ops.dry) fs.mkdirSync(apiDir, { recursive: true });

  const sharedSink = new SecretSink('');
  for (const col of result.collections) scrubFolder(col, sharedSink);

  for (const col of result.collections) {
    const dir = ops.folder(apiDir, col.name);
    if (path.basename(dir) !== slugify(col.name)) report.renamed!.push({ kind: 'collection', from: slugify(col.name), to: path.basename(dir) });
    writeFolder(ops, dir, col, report);
    const n = countRequests(col);
    report.collections.push({ name: col.name, dir, requests: n, folders: countFolders(col) });
    report.requests += n;
  }

  // Environments: merge into api/environments.json with unique names.
  if (result.environments.length) {
    const envPath = path.join(apiDir, ENV_FILE);
    let envFile: EnvironmentsFile = emptyEnvironments();
    let envWritable = true;
    const envText = ops.read(envPath);
    if (envText !== undefined) {
      try {
        envFile = parseEnvironments(envText);
      } catch (e) {
        report.warnings.push(`Existing ${ENV_FILE} could not be parsed (${(e as Error).message}); environments were not imported.`);
        result = { ...result, environments: [] };
        envWritable = false; // never clobber a file we could not read
      }
    }
    const taken = new Set(Object.keys(envFile.environments).map((k) => k.toLowerCase()));
    for (const env of result.environments) {
      const wanted = env.name.trim() || 'imported';
      const name = uniqueName(wanted, taken);
      if (name !== wanted) report.renamed!.push({ kind: 'environment', from: wanted, to: name });
      const plain: VarMap = {};
      const secret: VarMap = {};
      for (const [k, v] of Object.entries(env.vars)) {
        if ((looksSecret(k) || env.secretKeys?.includes(k)) && v !== '' && !isTemplate(v)) secret[k] = v;
        else plain[k] = v;
      }
      envFile.environments[name] = plain;
      report.environments.push(name);
      if (Object.keys(secret).length) {
        const dot = path.join(workspaceRoot, `.env.${slugify(name)}`);
        const added: string[] = [];
        if (appendDotenv(dot, secret, `Secrets imported from ${result.source} for environment "${name}".\nKeep this file out of git.`, workspaceRoot, added, ops)) {
          report.dotenvFiles.push(dot);
        }
        report.secrets!.push({ file: dot, environment: name, keys: Object.keys(secret), added });
        report.secretsMoved += Object.keys(secret).length;
        // No rename needed: the extension and CLI both look up .env.<slug of name> first.
      }
      if (env.unreadable.length) {
        report.unreadable!.push({ environment: name, keys: [...env.unreadable] });
        report.warnings.push(`Environment "${name}": ${env.unreadable.length} encrypted variable(s) could not be imported (${env.unreadable.join(', ')}). Add their values to .env.${slugify(name)}.`);
      }
    }
    if (envWritable) {
      ops.write(workspaceRoot, envPath, serializeEnvironments(envFile));
      report.files!.push(envPath);
    }
  }

  if (sharedSink.count) {
    const dot = path.join(workspaceRoot, '.env');
    const added: string[] = [];
    if (appendDotenv(dot, sharedSink.vars, `Secrets extracted from requests imported from ${result.source}.\nKeep this file out of git.`, workspaceRoot, added, ops)) {
      report.dotenvFiles.push(dot);
    }
    report.secrets!.push({ file: dot, keys: Object.keys(sharedSink.vars), added });
    report.secretsMoved += sharedSink.count;
  }
  if (result.dotenvHints?.length) {
    const dot = path.join(workspaceRoot, '.env');
    const keys = [...new Set(result.dotenvHints)].filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k));
    if (appendDotenvHints(dot, keys, `Values needed by requests imported from ${result.source}.\nUncomment and fill in; requests using an empty variable are blocked until it has a value.\nKeep this file out of git.`, workspaceRoot, ops)) {
      if (!report.dotenvFiles.includes(dot)) report.dotenvFiles.push(dot);
    }
    report.fillIn = { file: dot, keys };
  }
  return report;
}

/** Append commented `# KEY=` lines for keys not already set or hinted. Returns true if the file changed. */
export function appendDotenvHints(file: string, keys: string[], header: string, root = path.dirname(file), ops: ImportOps = realOps()): boolean {
  assertSafeTarget(root, file);
  const text = ops.read(file) ?? '';
  const existing = parseDotenv(text);
  const fresh = keys.filter((k) => !Object.hasOwn(existing, k) && !new RegExp(`^#\\s*${k}=`, 'm').test(text));
  if (!fresh.length) return false;
  const sep = text && !text.endsWith('\n') ? '\n' : '';
  const block = [...header.split(/\r\n?|\n/).map((h) => `# ${h}`), ...fresh.map((k) => `# ${k}=`)].join('\n') + '\n';
  ops.write(root, file, text + sep + (text ? '\n' : '') + block);
  return true;
}

/** Dry-run several sources in order, sharing planned names, exactly as a sequential import would. */
export function planImports(results: ImportResult[], workspaceRoot: string, apiDir: string): WriteReport[] {
  const ops = dryImportOps();
  return results.map((r) => writeImport(r, workspaceRoot, apiDir, { ops }));
}

export function formatReport(r: WriteReport): string {
  const lines: string[] = [];
  lines.push(`Imported ${r.requests} request(s) in ${r.collections.length} collection(s).`);
  for (const c of r.collections) lines.push(`  - ${c.name}: ${c.requests} request(s), ${c.folders} folder(s) -> ${c.dir}`);
  if (r.environments.length) lines.push(`Environments: ${r.environments.join(', ')}`);
  if (r.secretsMoved) lines.push(`${r.secretsMoved} secret value(s) moved to: ${r.dotenvFiles.map((f) => path.basename(f)).join(', ') || '(already present)'}`);
  if (r.fillIn?.keys.length) lines.push(`Fill in before sending (commented in ${path.basename(r.fillIn.file)}): ${r.fillIn.keys.join(', ')}`);
  if (r.skipped.length) {
    lines.push(`Skipped (${r.skipped.length}):`);
    r.skipped.forEach((s) => lines.push(`  - ${s}`));
  }
  if (r.warnings.length) {
    lines.push(`Warnings (${r.warnings.length}):`);
    r.warnings.forEach((s) => lines.push(`  - ${s}`));
  }
  return lines.join('\n');
}
