/**
 * Plainwire MCP tools (no vscode import). Security model, enforced here and
 * not by the client:
 * - Paths: every request / folder / import path is resolved (realpath) and
 *   must stay inside the requests folder (runs) or the workspace (import
 *   source). environments.json is never runnable.
 * - Host gate: every outgoing HTTP hop (request, OAuth2 token, each redirect,
 *   URLs changed by captured values) is checked right before it is sent.
 *   Allowed: loopback, plus origins in <workspace>/.plainwire/mcp.json
 *   "allowedHosts" or --allow-host. No tool can change the allowlist.
 *   Redirects are followed manually so every hop is gated.
 * - Secrets: every .env value, every environment value whose name looks
 *   secret, resolved auth values and auth tokens are registered in a
 *   redactor; the final serialized text of EVERY tool result, errors
 *   included, is redacted. Sensitive header values are masked by name.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readRequest, scanFolder, flattenRequests, FolderNode } from '../model/store';
import { ENV_FILE, parseEnvironments, resolveVarMaps, EnvironmentsFile } from '../model/environments';
import { DYNAMIC_VARS, parseDotenv, looksSecret, substitute, VarMap } from '../model/variables';
import { isInside } from '../model/safefs';
import { maskTokenShapes, Redactor, REDACTED } from '../security/redact';
import { extractOrigin, isBuiltinTrusted } from '../security/hostTrust';
import { sendRequest, redirectHop, Sender, ResponseData, singleConnectionDispatcher } from '../http/send';
import { executeRequest, errorResponse } from '../auth/execute';
import { TokenCache } from '../auth/oauth2';
import { CookieJar } from '../http/cookies';
import { runCollection, RunItem } from '../runner/runner';
import { importPathAsync } from '../importers/index';
import { writeImport, formatReport } from '../importers/writer';
import type { ApiRequest } from '../model/schema';
import { preRunLoader } from '../prerun/load';
import { resolveInherited } from '../model/folderSettings';
import { ProxyConfig, proxySecrets } from '../http/proxy';
import { StreamManager, StreamLimits } from './streams';

export interface McpConfig {
  root: string;
  apiDir: string;
  env?: string;
  allowHosts?: string[];
  timeoutMs?: number;
  /** Outbound proxy (flags and env). Credentials in it are masked in every tool result. */
  proxy?: ProxyConfig;
  /** Test hook: the raw sender (default: real HTTP). */
  send?: Sender;
  /** Streaming session limits (tests shorten them). */
  streamLimits?: Partial<StreamLimits>;
}

const SENSITIVE_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token)$|token|secret|key|session/i;
const MAX_BODY_OUT = 64 * 1024;

export class ToolError extends Error {}

function real(p: string): string {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

export class PlainwireTools {
  readonly redactor = new Redactor();
  readonly tokenCache = new TokenCache();
  readonly streams: StreamManager;
  /** Cookies from Set-Cookie, kept for this server process only (memory, never written). Cookie values are registered as secrets. */
  readonly cookieJar = new CookieJar();
  constructor(private cfg: McpConfig) {
    this.redactor.add(...proxySecrets(cfg.proxy));
    this.streams = new StreamManager({
      redactor: this.redactor,
      root: cfg.root,
      timeoutMs: cfg.timeoutMs ?? 30000,
      hostAllowed: (u) => this.hostAllowed(u),
      gatedSender: () => this.gatedSender(),
      tokenCache: this.tokenCache,
    }, cfg.streamLimits);
  }

  // ---------- configuration ----------
  allowedOrigins(): string[] {
    const out = new Set<string>();
    for (const h of this.cfg.allowHosts ?? []) { const o = extractOrigin(h); if (o.ok) out.add(o.origin); }
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.cfg.root, '.plainwire', 'mcp.json'), 'utf8')) as { allowedHosts?: unknown };
      if (Array.isArray(j.allowedHosts)) for (const h of j.allowedHosts) { const o = extractOrigin(String(h)); if (o.ok) out.add(o.origin); }
    } catch { /* no file: loopback only */ }
    return [...out];
  }
  hostAllowed(url: string): { ok: true } | { ok: false; reason: string } {
    const o = extractOrigin(url);
    if (!o.ok) return { ok: false, reason: 'invalid URL' };
    if (isBuiltinTrusted(o.hostname) || this.allowedOrigins().includes(o.origin)) return { ok: true };
    return { ok: false, reason: `host ${o.origin} is not allowed for MCP. Allowed: loopback and origins listed in .plainwire/mcp.json "allowedHosts" (edit that file yourself; agents cannot change it).` };
  }

  private envFile(): EnvironmentsFile | undefined {
    const f = path.join(this.cfg.apiDir, ENV_FILE);
    try { return parseEnvironments(fs.readFileSync(f, 'utf8')); } catch { return undefined; }
  }
  private dotenv(name: string): VarMap | undefined {
    if (!/^\.env(\.[A-Za-z0-9_.-]+)?$/.test(name) || name.includes('..')) return undefined;
    try { return parseDotenv(fs.readFileSync(path.join(this.cfg.root, name), 'utf8')); } catch { return undefined; }
  }
  /** Register every secret-looking value we can know about. Called before every tool. */
  registerSecrets(): void {
    let names: string[] = [];
    try { names = fs.readdirSync(this.cfg.root).filter((n) => /^\.env(\..+)?$/.test(n)); } catch { /* none */ }
    for (const n of names) for (const v of Object.values(this.dotenv(n) ?? {})) this.addSecret(v);
    const ef = this.envFile();
    for (const env of Object.values(ef?.environments ?? {})) for (const [k, v] of Object.entries(env)) if (looksSecret(k)) this.addSecret(v);
  }
  addSecret(v: string | undefined): void {
    if (!v) return;
    this.redactor.add(v);
    const j = JSON.stringify(v).slice(1, -1);
    if (j !== v) this.redactor.add(j);
  }
  maps(envName?: string): VarMap[] {
    const ef = this.envFile();
    const active = envName ?? this.cfg.env;
    if (active && !(ef && Object.hasOwn(ef.environments, active))) throw new ToolError(`Unknown environment "${active}".`);
    return [...resolveVarMaps({ envFile: ef, active, dotenv: this.dotenv('.env'), dotenvActive: active ? this.dotenv(`.env.${active}`) : undefined }), DYNAMIC_VARS];
  }

  // ---------- paths ----------
  private inApi(rel: unknown, what: string): string {
    if (typeof rel !== 'string' || !rel.trim()) throw new ToolError(`${what} is required (a path relative to the requests folder).`);
    if (path.isAbsolute(rel) || rel.includes('\0')) throw new ToolError(`${what} must be relative to the requests folder.`);
    const api = real(this.cfg.apiDir);
    const p = real(path.resolve(api, rel));
    if (p !== api && !isInside(api, p)) throw new ToolError(`${what} is outside the requests folder.`);
    return p;
  }

  // ---------- gated sender ----------
  gatedSender(): Sender {
    const raw = this.cfg.send ?? sendRequest;
    return async (req, opts = {}) => {
      let cur = req;
      for (let hop = 0; ; hop++) {
        const g = this.hostAllowed(cur.url);
        if (!g.ok) return errorResponse(`Refused (host gate), nothing sent to this host: ${g.reason}`);
        const res = await raw(cur, { ...opts, followRedirects: false });
        const loc = res.headers.find(([k]) => k.toLowerCase() === 'location')?.[1];
        if (opts.followRedirects === false || ![301, 302, 303, 307, 308].includes(res.status) || !loc) return res;
        if (hop >= (opts.maxRedirects ?? 10)) throw new Error('Too many redirects.');
        const n = redirectHop(new URL(cur.url), loc, res.status, cur.method, cur.headers, cur.body);
        cur = { ...cur, url: n.url.toString(), method: n.method, headers: n.headers, body: n.body };
      }
    };
  }

  private registerAuth(req: ApiRequest, maps: VarMap[]): void {
    const walk = (v: unknown) => {
      if (typeof v === 'string') this.addSecret(substitute(v, ...maps).text);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    const a = { ...(req.auth as unknown as Record<string, unknown>) };
    delete a.type;
    walk(a);
    for (const h of req.headers ?? []) if (h.name && SENSITIVE_HEADER.test(h.name)) this.addSecret(substitute(h.value ?? '', ...maps).text);
  }

  private shapeResponse(r: ResponseData) {
    const body = r.binary ? '(binary body not shown)' : r.body.length > MAX_BODY_OUT ? r.body.slice(0, MAX_BODY_OUT) + '\n... (truncated for MCP)' : r.body;
    return {
      status: r.status, statusText: r.statusText, timeMs: r.timeMs, sizeBytes: r.sizeBytes,
      headers: r.headers.map(([k, v]) => [k, SENSITIVE_HEADER.test(k) ? REDACTED : v]),
      body, error: r.error,
    };
  }

  private registerCookies(): void {
    for (const c of this.cookieJar.list()) this.addSecret(c.value);
  }

  /** Pre-run requests: confined to the requests folder; their auth values are registered as secrets. */
  private preRunLoad(maps: VarMap[]) {
    const load = preRunLoader(this.cfg.apiDir);
    return (rel: string) => { const r = load(rel); this.registerAuth(r, maps); return r; };
  }

  // ---------- tools ----------
  listRequests() {
    const tree = scanFolder(this.cfg.apiDir);
    const api = real(this.cfg.apiDir);
    return flattenRequests(tree).filter((n) => isInside(api, real(n.file))).map((n) => {
      let url = '';
      let protocol = 'http';
      try { const r = readRequest(n.file); url = r.url; protocol = (r as { protocol?: string }).protocol ?? 'http'; } catch { /* listed with its error */ }
      return { path: path.relative(api, real(n.file)).split(path.sep).join('/'), name: n.name, method: n.method, protocol, url, error: n.error };
    });
  }

  getEnvironments() {
    const ef = this.envFile();
    return {
      active: this.cfg.env ?? null,
      environments: Object.entries(ef?.environments ?? {}).map(([name, vars]) => ({
        name,
        variables: Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, looksSecret(k) ? REDACTED : v])),
      })),
      dotenv: '.env values are secrets and are never shown; their names: ' + Object.keys(this.dotenv('.env') ?? {}).join(', '),
    };
  }

  async runRequest(args: { path?: unknown; environment?: unknown }) {
    const file = this.inApi(args.path, 'path');
    if (path.basename(file) === ENV_FILE || !file.endsWith('.json')) throw new ToolError('path must be a request .json file.');
    let req: ApiRequest;
    try { req = resolveInherited(readRequest(file), file, this.cfg.apiDir); } catch (e) { throw new ToolError('Not a Plainwire request: ' + (e as Error).message); }
    const proto = (req as { protocol?: string }).protocol;
    if (proto && proto !== 'http') throw new ToolError(`${proto} requests are not supported by run_request (HTTP and GraphQL only). Use open_stream, then stream_send / stream_read / stream_close.`);
    const maps = this.maps(typeof args.environment === 'string' ? args.environment : undefined);
    this.registerAuth(req, maps);
    const x = await executeRequest(req, maps, this.gatedSender(), { timeoutMs: this.cfg.timeoutMs ?? 30000, cache: this.tokenCache, redactor: this.redactor, cookieJar: this.cookieJar, onCookiesChanged: () => this.registerCookies(), preRun: { load: this.preRunLoad(maps), state: new Map() }, ntlmDispatcher: singleConnectionDispatcher });
    if (x.missingVars.length) return { sent: false, error: 'Unresolved variables: ' + x.missingVars.join(', ') + '. Nothing was sent.' };
    return { sent: !x.notSent, method: x.method, url: x.url, response: this.shapeResponse(x.response), expect: x.expect, warning: x.tlsWarning, scriptLogs: x.scriptLogs, preRun: x.preRun };
  }

  async runCollection(args: { folder?: unknown; environment?: unknown }) {
    const dir = args.folder === undefined || args.folder === '' || args.folder === '.' ? real(this.cfg.apiDir) : this.inApi(args.folder, 'folder');
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new ToolError('folder not found.');
    const api = real(this.cfg.apiDir);
    // A symlinked sub-folder could point outside the requests folder: those files are never run.
    const items: RunItem[] = flattenRequests(scanFolder(dir) as FolderNode).filter((n) => isInside(api, real(n.file))).map((n) => {
      const it: RunItem = { file: n.file, label: path.relative(api, real(n.file)).split(path.sep).join('/') };
      try { it.request = resolveInherited(readRequest(n.file), n.file, this.cfg.apiDir); } catch (e) { it.loadError = (e as Error).message; }
      return it;
    });
    const maps = this.maps(typeof args.environment === 'string' ? args.environment : undefined);
    for (const it of items) if (it.request) this.registerAuth(it.request, maps);
    const s = await runCollection(items, maps, this.gatedSender(), { timeoutMs: this.cfg.timeoutMs ?? 30000, tokenCache: this.tokenCache, redactor: this.redactor, cookieJar: this.cookieJar, onCookiesChanged: () => this.registerCookies(), preRun: { load: this.preRunLoad(maps) } });
    return { passed: s.passed, failed: s.failed, skipped: s.skipped ?? 0, totalMs: s.totalMs, results: s.results.map((r) => ({ path: r.label, method: r.method, url: r.url, status: r.status, expected: r.expected, passed: r.passed, timeMs: r.timeMs, message: r.message, skipped: r.skipped })) };
  }

  async importFile(args: { path?: unknown; write?: unknown }) {
    if (typeof args.path !== 'string' || !args.path.trim()) throw new ToolError('path is required (a file inside the workspace).');
    const root = real(this.cfg.root);
    const src = real(path.resolve(root, args.path));
    if (!isInside(root, src)) throw new ToolError('Import source must be inside the workspace.');
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new ToolError('Import source not found.');
    const result = await importPathAsync(src);
    const report = writeImport(result, this.cfg.root, this.cfg.apiDir, { dryRun: args.write !== true });
    this.registerSecrets();
    return { written: args.write === true, report: formatReport(report), note: args.write === true ? undefined : 'Preview only. Call again with write: true to write the files into the requests folder.' };
  }

  async openStream(args: { path?: unknown; environment?: unknown; waitMs?: unknown; message?: unknown }) {
    const file = this.inApi(args.path, 'path');
    if (path.basename(file) === ENV_FILE || !file.endsWith('.json')) throw new ToolError('path must be a request .json file.');
    let req: ApiRequest;
    try { req = resolveInherited(readRequest(file), file, this.cfg.apiDir); } catch (e) { throw new ToolError('Not a Plainwire request: ' + (e as Error).message); }
    const maps = this.maps(typeof args.environment === 'string' ? args.environment : undefined);
    this.registerAuth(req, maps);
    const rel = path.relative(real(this.cfg.apiDir), file).split(path.sep).join('/');
    return this.streams.open(rel, req, maps, args);
  }

  /** Run a tool and return redacted text. Never throws. */
  async call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    this.registerSecrets();
    let out: unknown;
    let isError = false;
    try {
      switch (name) {
        case 'list_requests': out = this.listRequests(); break;
        case 'get_environments': out = this.getEnvironments(); break;
        case 'run_request': out = await this.runRequest(args); break;
        case 'run_collection': out = await this.runCollection(args); break;
        case 'import': out = await this.importFile(args); break;
        case 'open_stream': out = await this.openStream(args); break;
        case 'stream_send': out = await this.streams.send(args); break;
        case 'stream_read': out = await this.streams.read(args); break;
        case 'stream_close': out = await this.streams.close(args); break;
        case 'list_streams': out = this.streams.list(); break;
        default: throw new ToolError(`Unknown tool "${name}".`);
      }
    } catch (e) {
      isError = true;
      out = { error: e instanceof Error ? e.message : String(e) };
    }
    // Known secrets by value, then fresh tokens (JWTs, token-shaped fields) by shape.
    return { text: this.redactor.redact(JSON.stringify(maskTokenShapes(out), null, 2)), isError };
  }
}

export const TOOL_DEFS = [
  { name: 'list_requests', description: 'List saved Plainwire requests (path, name, method, protocol, URL template). Never includes secrets.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_environments', description: 'List environments and their variables. Secret values are masked.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'run_request', description: 'Send one saved HTTP/GraphQL request (for WebSocket / SSE / Socket.IO / gRPC use open_stream) and return the response (secrets masked). Only loopback and allowlisted hosts are contacted.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Request file path from list_requests' }, environment: { type: 'string' } }, required: ['path'], additionalProperties: false } },
  { name: 'run_collection', description: 'Run every request in a folder (default: all) with assertions; returns pass/fail per request.', inputSchema: { type: 'object', properties: { folder: { type: 'string', description: 'Folder relative to the requests folder' }, environment: { type: 'string' } }, additionalProperties: false } },
  { name: 'import', description: 'Import a Postman / OpenAPI / Thunder / Swagger file from inside the workspace into the requests folder. Preview by default; write: true writes. Secrets go to .env.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, write: { type: 'boolean' } }, required: ['path'], additionalProperties: false } },
  { name: 'open_stream', description: 'Open a saved WebSocket, SSE, Socket.IO or gRPC request (gRPC: unary, server-, client- or bidi-streaming) as a session. Returns a sessionId plus the first events. Only loopback and allowlisted hosts; secrets masked. Sessions expire when idle (see list_streams for limits).', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Request file path from list_requests (protocol websocket, sse, socketio or grpc)' }, environment: { type: 'string' }, message: { description: 'gRPC only: the first request message (JSON object); default: the saved message', type: ['object', 'string'] }, waitMs: { type: 'number', description: 'Wait up to this long for the connection to open or fail (default 5000)' } }, required: ['path'], additionalProperties: false } },
  { name: 'stream_send', description: 'Send on an open stream session: WebSocket text message; Socket.IO event (event name, payload); gRPC client/bidi stream message, end: true half-closes. message may be a string or a JSON object/array (e.g. {"action":"subscribe"}); objects are serialized to JSON text for WebSocket, sent as a JSON payload for Socket.IO, and used as the request message for gRPC. json: {...} is the same as message: {...}. {{vars}} are substituted (secret variables are refused, also inside object values). SSE is receive-only.', inputSchema: { type: 'object', properties: { sessionId: { type: 'string' }, message: { description: 'Text, or a JSON object/array (serialized for WebSocket; JSON payload for Socket.IO; object for gRPC)', type: ['string', 'object', 'array'] }, event: { type: 'string', description: 'Socket.IO event name (default: the request\'s event, else "message")' }, json: { type: ['boolean', 'object', 'array'], description: 'An object/array to send as JSON (alternative to message). Socket.IO only: true parses a string message as JSON, false sends it as a string.' }, end: { type: 'boolean', description: 'gRPC: half-close the request stream' } }, required: ['sessionId'], additionalProperties: false } },
  { name: 'stream_read', description: 'Read events (received, sent, open, close, error, info) from a stream session after a cursor (default: everything not yet read). waitMs waits for at least one new event. Secrets masked.', inputSchema: { type: 'object', properties: { sessionId: { type: 'string' }, after: { type: 'number', description: 'Return events with seq greater than this (nextCursor of a previous read). A value past the last event is clamped and reported as cursorClamped; it never skips unread events.' }, waitMs: { type: 'number', description: 'Wait up to this long for a new event (max 30000)' }, max: { type: 'number', description: 'Most events to return (default 100)' } }, required: ['sessionId'], additionalProperties: false } },
  { name: 'stream_close', description: 'Close a stream session and return any events not yet read.', inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } }, required: ['sessionId'], additionalProperties: false } },
  { name: 'list_streams', description: 'List open stream sessions (state, unread events, idle expiry) and the session limits.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
];
