import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { unresolvedMessage } from '../model/variables';
import { ApiRequest, normalizeRequest, serializeRequest } from '../model/schema';
import { readRequest, writeRequest, scanFolder, flattenRequests } from '../model/store';
import { buildRequest } from '../http/build';
import { getProxyConfig, proxyStatusLine } from '../http/proxy';
import { autoHeaders } from '../http/autoHeaders';
import { ResponseData, sendRequest, singleConnectionDispatcher } from '../http/send';
import { storablePath, FileReader, makeFileReader, isInside } from '../http/files';
import { uploadReader } from './uploads';
import { introspectionRequest, parseIntrospectionResponse, SchemaCache } from '../graphql/introspect';

/** Introspection results for this VS Code session (memory only). */
export const graphqlSchemaCache = new SchemaCache();
import { executeRequest } from '../auth/execute';
import { preRunLoader } from '../prerun/load';
import { movedPath } from '../model/move';
import { resolveInherited, folderChain, inheritedSummary } from '../model/folderSettings';
import type { PreRunState } from '../prerun/prerun';
import { preRunSummary } from '../runner/runner';
import { authCodeOptions } from './authCodeHost';
import { sessionTokenCache } from '../auth/oauth2';
import { sessionRedactor, StreamDisplay } from '../security/redact';
import { AssertionCheck } from '../assert/evaluate';
import { EnvManager } from './env';
import { nonce } from './util';
import { editorCsp } from './csp';
import { responseExt } from '../http/responseExt';
import { jarFor } from './cookieStore';
import { confirmHosts, hostsNeedConfirmation } from './hostGate';
import { ActivityLog } from './activityView';
import { describeVars, unresolvedLine } from '../model/varTokens';
import { isStreaming } from '../model/schema';
import { substitute, VarMap } from '../model/variables';
import { prepareStream, registerStreamSecrets, typedMessageMask } from '../stream/prepare';
import { StreamState, TimelineEvent, WsSession } from '../stream/websocket';
import { GqlWsSession } from '../stream/graphqlWs';
import { SseSession } from '../stream/sse';
// gRPC libraries (~1 MB) are loaded on first use, not at activation.
import type { GrpcSession } from '../grpc/session';
const grpcLib = () => import('../grpc/session');
const sioLib = () => import('../stream/socketio');
import { TLS_OFF_WARNING } from '../auth/execute';

/**
 * The user's own request panel shows incoming stream messages, response headers/metadata and close
 * reasons as received (same rule as the HTTP response panel). MCP sessions never set this.
 */
const OWN_PANEL: StreamDisplay = { unmaskIncoming: true };

/** Timeline entries kept per editor (memory only, oldest dropped first). */
const MAX_TIMELINE = 2000;

const VAR_NAME_RE = /^[A-Za-z0-9_.$-]{1,200}$/;
const MAX_VAR_NAMES = 500;

interface HistoryEntry {
  at: string;
  method: string;
  url: string;
  env: string | null;
  /** Redacted (registered secrets and OAuth2 tokens are masked). */
  response: ResponseData;
  /** null when the request has no expectations. */
  tests: { passed: boolean; statusPassed: boolean; expectedStatus: string; checks: AssertionCheck[] } | null;
  /** Present when TLS verification was off for this send. */
  tlsWarning?: string;
  /** console output of pre/post scripts (redacted). */
  scriptLogs?: string[];
  /** The request has pre/post scripts: the Script logs tab is shown even when nothing was logged. */
  scriptsRan?: boolean;
  /** One-line summary of the pre-run phase (request paths only, no values). */
  preRun?: string;
}

/** "once" / "everyMins" pre-run state for the whole VS Code session (memory only). */
const preRunState: PreRunState = new Map();

/** One webview editor per request file. History lives in memory only. */
/** Sidebar Activity log (set by activate); every send from an editor is recorded there. */
let activityLog: ActivityLog | undefined;
export function setActivityLog(log: ActivityLog | undefined): void { activityLog = log; }
export function getActivityLog(): ActivityLog | undefined { return activityLog; }

/** Webview type of request tabs (also the serializer key in extension.ts). */
export const REQUEST_VIEW_TYPE = 'plainwire.request';

export class RequestPanel {
  private static panels = new Map<string, RequestPanel>();
  private static lastActive: RequestPanel | undefined;

  private history: HistoryEntry[] = [];
  private lastWritten = '';
  private inflight: AbortController | undefined;
  private disposables: vscode.Disposable[] = [];
  private varNames: string[] = [];
  private ws: WsSession | undefined;
  private gqlWs: GqlWsSession | undefined;
  private sse: SseSession | undefined;
  private grpc: GrpcSession | undefined;
  private sio: import('../stream/socketio').SioSession | undefined;
  private streamState: StreamState = 'closed';
  private streamInfo: { protocol?: string; kind?: 'websocket' | 'sse' | 'grpc' | 'socketio' | 'graphql-ws'; tlsOff?: boolean; clientStreaming?: boolean } = {};
  /** The substituted variables used for the current gRPC call (new stream messages resolve {{vars}} with them). */
  private grpcMaps: VarMap[] = [];
  private timeline: TimelineEvent[] = [];
  private connecting = false;

  static open(ctx: vscode.ExtensionContext, env: EnvManager, file: string): RequestPanel {
    const existing = RequestPanel.panels.get(file);
    if (existing) {
      existing.panel.reveal();
      return existing;
    }
    const p = new RequestPanel(ctx, env, file);
    RequestPanel.panels.set(file, p);
    return p;
  }

  /**
   * Window reload: VS Code hands back the request tabs that were open. Each is
   * reattached to its file (see restoreTarget); a tab whose file is gone or is
   * outside the requests folder is closed.
   */
  static restore(ctx: vscode.ExtensionContext, env: EnvManager, panel: vscode.WebviewPanel, file: string | undefined): void {
    if (!file || RequestPanel.panels.has(file)) {
      if (file) RequestPanel.panels.get(file)?.panel.reveal();
      panel.dispose();
      return;
    }
    RequestPanel.panels.set(file, new RequestPanel(ctx, env, file, panel));
  }

  static active(): RequestPanel | undefined {
    for (const p of RequestPanel.panels.values()) if (p.panel.active) return p;
    return RequestPanel.lastActive;
  }

  /** Called when files change on disk (rename/delete/external edit). */
  static onFileChanged(file: string): void {
    RequestPanel.panels.get(file)?.reloadFromDisk();
  }

  static onFileDeleted(file: string): void {
    RequestPanel.panels.get(file)?.panel.dispose();
  }

  static onFileRenamed(oldFile: string, newFile: string): void {
    const p = RequestPanel.panels.get(oldFile);
    if (!p) return;
    RequestPanel.panels.delete(oldFile);
    p.file = newFile;
    RequestPanel.panels.set(newFile, p);
    p.reloadFromDisk(true);
  }

  /** A request file or folder moved (tree drag and drop): re-point every open tab under it, then reload so inherited folder settings follow. */
  static onPathMoved(from: string, to: string): void {
    for (const file of [...RequestPanel.panels.keys()]) {
      const next = movedPath(file, from, to);
      if (next) RequestPanel.onFileRenamed(file, next);
    }
  }

  /** A request file or folder was replaced or removed: close tabs under it. */
  static onPathRemoved(target: string): void {
    for (const file of [...RequestPanel.panels.keys()]) if (movedPath(file, target, target)) RequestPanel.panels.get(file)?.panel.dispose();
  }

  static disposeAll(): void {
    for (const p of RequestPanel.panels.values()) p.panel.dispose();
  }

  private readonly panel: vscode.WebviewPanel;

  private constructor(private ctx: vscode.ExtensionContext, private env: EnvManager, private file: string, restored?: vscode.WebviewPanel) {
    // dist/ holds the bundled Monaco body editor (bodyEditor.js/.css, editorWorker.js).
    const localResourceRoots = [vscode.Uri.joinPath(ctx.extensionUri, 'media'), vscode.Uri.joinPath(ctx.extensionUri, 'dist')];
    if (restored) {
      this.panel = restored;
      this.panel.webview.options = { enableScripts: true, localResourceRoots };
      this.panel.title = path.basename(file, '.json');
    } else {
      this.panel = vscode.window.createWebviewPanel(REQUEST_VIEW_TYPE, path.basename(file, '.json'), vscode.ViewColumn.Active, {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots,
      });
    }
    this.panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'icon.png');
    this.panel.webview.html = this.html();
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) RequestPanel.lastActive = this;
    }, null, this.disposables);
    this.panel.webview.onDidReceiveMessage((m) => this.onMessage(m), null, this.disposables);
    this.disposables.push(env.onDidChange(() => this.postEnv()));
    RequestPanel.lastActive = this;
  }

  private dispose(): void {
    this.inflight?.abort();
    this.ws?.dispose();
    this.gqlWs?.dispose();
    this.grpc?.dispose();
    this.sse?.dispose();
    this.sio?.dispose();
    RequestPanel.panels.delete(this.file);
    if (RequestPanel.lastActive === this) RequestPanel.lastActive = undefined;
    this.disposables.forEach((d) => d.dispose());
  }

  private load(): ApiRequest | undefined {
    try {
      const r = readRequest(this.file);
      this.lastWritten = serializeRequest(r);
      this.panel.title = r.name;
      return r;
    } catch (e) {
      void vscode.window.showErrorMessage(`Cannot open ${path.basename(this.file)}: ${(e as Error).message}`);
      return undefined;
    }
  }

  private reloadFromDisk(force = false): void {
    if (!fs.existsSync(this.file)) return;
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      return;
    }
    if (!force && text === this.lastWritten) return; // our own write
    const r = this.load();
    if (r) void this.panel.webview.postMessage({ type: 'load', request: r, file: this.relFile(), preRunTargets: this.preRunTargets(), inherited: this.inheritedInfo(r) });
  }

  /** What this request inherits from _folder.json files (names and auth type only, never values). */
  private inheritedInfo(r: ApiRequest): { headers: { name: string; from: string }[]; auth?: { type: string; from: string }; error?: string } {
    if (!this.env.apiDir) return { headers: [] };
    try { return inheritedSummary(r, folderChain(this.env.apiDir, this.file)); } catch (e) { return { headers: [], error: (e as Error).message }; }
  }

  /** Request paths (relative to the requests folder) this request can pre-run: every HTTP/GraphQL request but itself. */
  private preRunTargets(): string[] {
    const api = this.env.apiDir;
    if (!api || !fs.existsSync(api)) return [];
    try {
      return flattenRequests(scanFolder(api))
        .filter((n) => path.resolve(n.file) !== path.resolve(this.file))
        .flatMap((n) => { try { return isStreaming(readRequest(n.file)) ? [] : [path.relative(api, n.file).split(path.sep).join('/')]; } catch { return []; } })
        .slice(0, 500);
    } catch { return []; }
  }

  private relFile(): string {
    const ws = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(this.file));
    return ws ? path.relative(ws.uri.fsPath, this.file) : this.file;
  }

  private postEnv(): void {
    void this.panel.webview.postMessage({ type: 'env', active: this.env.active ?? null });
    this.postVars();
  }

  /** Tooltip info for {{vars}}. describeVars masks secret-looking names; real secret values never reach the webview. */
  private postVars(): void {
    // Values registered with the session redactor (OAuth2 tokens, captured secrets) are masked too.
    const masked = this.env.varMaps().map((m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, sessionRedactor.redact(v)])));
    const info = describeVars(this.varNames, ...masked);
    const line = unresolvedLine(info.filter((v) => !v.resolved).map((v) => v.name));
    void this.panel.webview.postMessage({ type: 'vars', info, line, env: this.env.active ?? null });
  }

  private historyItems(): { i: number; at: string; status: number; timeMs: number; method: string; error: boolean }[] {
    return this.history.map((h, i) => ({ i, at: h.at, status: h.response.status, timeMs: h.response.timeMs, method: h.method, error: !!h.response.error }));
  }

  /** Response body "Save...": the user picks the target; nothing is written without the dialog. */
  private async saveResponse(text: string, contentType: string): Promise<void> {
    const ext = responseExt(contentType, text);
    const dir = path.dirname(this.file);
    const base = path.basename(this.file).replace(/\.json$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-') || 'response';
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(dir, `${base}-response.${ext}`)), saveLabel: 'Save response' });
    if (!target) return;
    try {
      await vscode.workspace.fs.writeFile(target, Buffer.from(text, 'utf8'));
      void vscode.window.showInformationMessage(`Response saved to ${target.fsPath}`);
    } catch (e) {
      void vscode.window.showErrorMessage(`Could not save the response: ${(e as Error).message}`);
    }
  }

  private save(raw: unknown): ApiRequest | undefined {
    try {
      const req = normalizeRequest(raw);
      // Header names and values are stored trimmed (the same trim happens on send).
      req.headers = req.headers.map((h) => ({ ...h, name: h.name.trim(), value: h.value.trim() }));
      const text = serializeRequest(req);
      if (text !== this.lastWritten) {
        writeRequest(this.file, req);
        this.lastWritten = text;
      }
      this.panel.title = req.name;
      const liveKind = req.body.type === 'graphql' && (!req.protocol || req.protocol === 'http') ? 'graphql-ws' : req.protocol;
      if (this.streamState !== 'closed' && this.streamInfo.kind !== liveKind) this.disconnect();
      return req;
    } catch (e) {
      void this.panel.webview.postMessage({ type: 'error', message: (e as Error).message });
      return undefined;
    }
  }

  /** Resolved URL used as the schema cache key. */
  private schemaKey(req: ApiRequest): string {
    return buildRequest({ ...req, body: { type: 'none' } }, this.env.varMaps()).url;
  }

  /** Headers tab "Auto-generated" list: computed here (variables, cookie jar); secrets masked. */
  private async postAutoHeaders(raw: unknown): Promise<void> {
    let req: ApiRequest;
    try { req = normalizeRequest(raw); } catch { return; }
    let cookieHeader: string | undefined;
    try {
      const url = buildRequest(req, this.env.varMaps()).url;
      cookieHeader = (await jarFor(this.env.active))?.jar.header(new URL(url));
    } catch { /* invalid URL or no jar: no Cookie row */ }
    const rows = autoHeaders(req, this.env.varMaps(), { cookieHeader }).map((h) => ({ ...h, value: sessionRedactor.redact(h.value) }));
    void this.panel.webview.postMessage({ type: 'autoHeaders', rows });
  }

  private postCachedSchema(raw: unknown): void {
    const req = this.save(raw);
    if (!req || req.body.type !== 'graphql') return;
    const hit = graphqlSchemaCache.get(this.schemaKey(req));
    if (!hit && req.body.schemaFile) { void this.readSchemaFile(req, req.body.schemaFile); return; }
    void this.panel.webview.postMessage(hit ? { type: 'graphqlSchema', ok: true, data: hit.data, fetchedAt: hit.fetchedAt } : { type: 'graphqlSchema', ok: false });
  }

  /** Saved schema path: read only inside the workspace folder (a shared request must not read files from elsewhere). */
  private async readSchemaFile(req: ApiRequest, rel: string): Promise<void> {
    const root = this.env.root;
    const abs = root ? path.resolve(root, rel) : '';
    if (!root || !isInside(root, abs)) {
      void this.panel.webview.postMessage({ type: 'graphqlSchema', ok: false, error: `Saved schema file ${rel} is outside the workspace folder; not read. Use Schema file... to load it.` });
      return;
    }
    await this.loadSchemaUri(req, vscode.Uri.file(abs));
  }

  private async loadSchemaUri(req: ApiRequest, uri: vscode.Uri, schemaFile?: string): Promise<void> {
    try {
      const st = await vscode.workspace.fs.stat(uri);
      if (st.size > 5 * 1024 * 1024) throw new Error('the file is larger than 5 MB');
      const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
      const fetchedAt = 'from ' + path.basename(uri.fsPath);
      const data = { sdl: text };
      graphqlSchemaCache.set(this.schemaKey(req), data, fetchedAt);
      void this.panel.webview.postMessage({ type: 'graphqlSchema', ok: true, data, fetchedAt, schemaFile });
    } catch (e) {
      void this.panel.webview.postMessage({ type: 'graphqlSchema', ok: false, error: 'Schema file could not be read: ' + (e instanceof Error ? e.message : String(e)) });
    }
  }

  /** Load a schema from a local SDL / introspection JSON file (parsed in the webview). */
  private async loadSchemaFile(raw: unknown): Promise<void> {
    const req = this.save(raw);
    if (!req || req.body.type !== 'graphql') return;
    const pick = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Load schema', defaultUri: this.env.root ? vscode.Uri.file(this.env.root) : undefined, filters: { 'GraphQL schema': ['graphql', 'graphqls', 'gql', 'json'], 'All files': ['*'] } });
    if (!pick || !pick[0]) return;
    await this.loadSchemaUri(req, pick[0], storablePath(this.env.root, pick[0].fsPath));
  }

  /**
   * URL pasted / left in GraphQL mode: fetch the schema without any prompt, but only when
   * nothing would need confirming (host already trusted, variables resolve, no interactive auth).
   * Otherwise tell the webview why, so the user presses Fetch schema (which goes through the host gate).
   */
  private async autoFetchSchema(raw: unknown): Promise<void> {
    const skip = (reason: string) => void this.panel.webview.postMessage({ type: 'graphqlSchemaAutoSkipped', reason });
    const saved = this.save(raw);
    if (!saved || saved.body.type !== 'graphql') return;
    const req = introspectionRequest(saved);
    const maps = this.env.varMaps();
    const built = buildRequest(req, maps);
    if (!/^https?:\/\/[^/{}]+/i.test(built.url)) return skip('');
    if (built.missingVars.length) return skip('Schema not fetched automatically: the URL or headers use unresolved variables. Press Fetch schema.');
    if (req.auth.type === 'oauth2' || req.auth.type === 'inherit') return skip('Schema not fetched automatically for this auth type. Press Fetch schema.');
    if (hostsNeedConfirmation(this.ctx, [{ name: req.name, request: req }], maps)) return skip('Schema not fetched automatically: this host is not trusted yet. Press Fetch schema to confirm it.');
    await this.fetchSchema(raw);
  }

  /** Introspection with the same confirmations as Send (unresolved vars, host, files). */
  private async fetchSchema(raw: unknown): Promise<void> {
    const fail = (error: string) => void this.panel.webview.postMessage({ type: 'graphqlSchema', ok: false, error });
    const saved = this.save(raw);
    if (!saved) return fail('Request could not be saved.');
    const req = introspectionRequest(saved);
    const maps = this.env.varMaps();
    const built = buildRequest(req, maps);
    if (!built.url) return fail('URL is empty.');
    let allowUnresolved = false;
    if (built.missingVars.length) {
      const msg = unresolvedMessage(built.missingVars, ...maps);
      const choice = await vscode.window.showWarningMessage(msg.replace(/; nothing was sent\.$/, '.'), { modal: true }, 'Send anyway');
      if (choice !== 'Send anyway') return fail(msg);
      allowUnresolved = true;
    }
    if (!(await confirmHosts(this.ctx, [{ name: req.name, request: req }], maps))) return fail('Schema fetch cancelled: host not confirmed.');
    const readFile = await uploadReader(this.env.root, [{ name: req.name, request: req }], maps);
    if (!readFile) return fail('Schema fetch cancelled: file outside the workspace not confirmed.');
    const timeoutMs = vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000);
    const cj = await jarFor(this.env.active);
    const x = await executeRequest(req, maps, sendRequest, { timeoutMs, cache: sessionTokenCache, redactor: sessionRedactor, allowUnresolved, cookieJar: cj?.jar, onCookiesChanged: cj?.changed, readFile, authCode: authCodeOptions(this.ctx) });
    const r = parseIntrospectionResponse(x.response);
    if (!r.ok) return fail(r.error + (x.tlsWarning ? ` (${x.tlsWarning})` : ''));
    const fetchedAt = new Date().toLocaleTimeString();
    graphqlSchemaCache.set(built.url, r.data, fetchedAt);
    void this.panel.webview.postMessage({ type: 'graphqlSchema', ok: true, data: r.data, fetchedAt });
  }

  /** Trigger a send from outside (command/keybinding). */
  requestSend(): void {
    void this.panel.webview.postMessage({ type: 'triggerSend' });
  }

  private async send(raw: unknown): Promise<void> {
    const saved = this.save(raw);
    if (!saved) return;
    // Folder settings (_folder.json): inherited headers and auth are applied to what is sent, not to the file.
    let req: ApiRequest;
    try { req = resolveInherited(saved, this.file, this.env.apiDir); } catch (e) {
      void this.panel.webview.postMessage({ type: 'error', message: `Folder settings: ${(e as Error).message}. Nothing was sent.` });
      return;
    }
    if (isStreaming(req)) return this.connect(req);
    const maps = this.env.varMaps();
    const built = buildRequest(req, maps);
    if (!built.url) {
      void this.panel.webview.postMessage({ type: 'error', message: 'URL is empty.' });
      return;
    }
    let allowUnresolved = false;
    if (built.missingVars.length) {
      const msg = unresolvedMessage(built.missingVars, ...maps);
      const choice = await vscode.window.showWarningMessage(msg.replace(/; nothing was sent\.$/, '.'), { modal: true }, 'Add Variable...', 'Send anyway');
      if (choice === 'Add Variable...') {
        void this.panel.webview.postMessage({ type: 'error', message: msg });
        for (const name of built.missingVars) if (!(await vscode.commands.executeCommand<boolean>('plainwire.addVariable', name))) break;
        return;
      }
      if (choice !== 'Send anyway') {
        void this.panel.webview.postMessage({ type: 'error', message: msg });
        return;
      }
      allowUnresolved = true;
    }
    // Pre-run requests are confirmed with the main request (every step, even ones a condition may skip).
    const preLoad = this.env.apiDir ? preRunLoader(this.env.apiDir) : undefined;
    const sendable = [{ name: req.name, request: req }];
    if (preLoad) for (const st of req.preRun?.steps ?? []) { try { sendable.push({ name: st.request, request: preLoad(st.request) }); } catch { /* reported when it runs */ } }
    if (!(await confirmHosts(this.ctx, sendable, maps))) {
      void this.panel.webview.postMessage({ type: 'error', message: 'Send cancelled: host not confirmed.' });
      return;
    }
    const readFile = await uploadReader(this.env.root, sendable, maps);
    if (!readFile) {
      void this.panel.webview.postMessage({ type: 'error', message: 'Send cancelled: file outside the workspace not confirmed.' });
      return;
    }
    this.inflight?.abort();
    const ctrl = new AbortController();
    this.inflight = ctrl;
    void this.panel.webview.postMessage({ type: 'sending', missing: built.missingVars });
    const timeoutMs = vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000);
    // OAuth2 token (if any) comes from the in-memory session cache; everything returned is redacted.
    const cj = await jarFor(this.env.active);
    const x = await executeRequest(req, maps, sendRequest, { timeoutMs, signal: ctrl.signal, cache: sessionTokenCache, redactor: sessionRedactor, allowUnresolved, keepRaw: true, cookieJar: cj?.jar, onCookiesChanged: cj?.changed, readFile, captured: maps[0], authCode: authCodeOptions(this.ctx), preRun: preLoad ? { load: preLoad, state: preRunState } : undefined, ntlmDispatcher: singleConnectionDispatcher });
    if (x.captured?.length || x.preRun?.ran.length) this.env.notifyChanged();
    if (this.inflight !== ctrl) return; // superseded
    this.inflight = undefined;
    const hasScripts = !!(req.scripts?.pre || req.scripts?.post);
    // Script-only requests show Tests too (pw.test results and script errors are checks).
    const hasExpect = (!!req.expect && (req.expect.status !== undefined || req.expect.maxTimeMs !== undefined || !!req.expect.assertions?.length)) || !!req.capture?.length || (hasScripts && x.expect.checks.length > 0);
    const entry: HistoryEntry = {
      at: new Date().toLocaleTimeString(),
      method: x.method,
      // The user's own response panel shows what the server sent (Pretty/Raw/Copy/Save/Find):
      // no masking here. Masking stays on MCP results, reports, logs, Activity and snippets.
      url: x.rawUrl ?? x.url,
      env: this.env.active ?? null,
      response: x.rawResponse ?? x.response,
      tests: hasExpect
        ? { passed: x.expect.passed, statusPassed: x.expect.statusPassed, expectedStatus: req.expect?.status !== undefined ? String(req.expect.status) : '2xx', checks: x.expect.checks }
        : null,
    };
    if (x.tlsWarning) entry.tlsWarning = x.tlsWarning;
    if (x.scriptLogs?.length) entry.scriptLogs = x.scriptLogs;
    if (hasScripts) entry.scriptsRan = true;
    if (x.preRun && (x.preRun.ran.length || x.preRun.skipped.length || x.preRun.cookiesCleared)) entry.preRun = preRunSummary(x.preRun);
    const max = Math.max(1, vscode.workspace.getConfiguration('plainwire').get<number>('historySize', 20));
    this.history.unshift(entry);
    void activityLog?.add({ at: new Date().toISOString(), file: this.file, name: req.name, method: x.method, url: sessionRedactor.redact(x.url), status: x.response.status, timeMs: x.response.timeMs, error: !!x.response.error, env: this.env.active ?? null });
    this.history.length = Math.min(this.history.length, max);
    void this.panel.webview.postMessage({
      type: 'response',
      entry,
      history: this.historyItems(),
      missing: x.missingVars,
    });
    // Values may have changed since the last check (.env edited, captures): refresh the unresolved line.
    this.postVars();
  }

  // ---------- WebSocket / SSE ----------

  private pushEvent(e: TimelineEvent): void {
    this.timeline.push(e);
    if (this.timeline.length > MAX_TIMELINE) this.timeline.splice(0, this.timeline.length - MAX_TIMELINE);
    void this.panel.webview.postMessage({ type: 'stream', event: e });
  }

  private postStreamState(): void {
    void this.panel.webview.postMessage({ type: 'streamState', state: this.streamState, connecting: this.connecting, info: this.streamInfo });
  }

  private disconnect(): void {
    this.ws?.close(1000, '');
    this.sse?.close();
    this.grpc?.cancel();
    this.sio?.close();
    this.gqlWs?.stop();
  }

  /** GraphQL subscription over WebSocket (graphql-transport-ws). Same confirmations as Connect. */
  private async gqlSubscribe(raw: unknown): Promise<void> {
    const fail = (message: string) => void this.panel.webview.postMessage({ type: 'error', message });
    const saved = this.save(raw);
    if (!saved || saved.body.type !== 'graphql') return;
    if (this.connecting || this.streamState === 'open' || this.streamState === 'connecting') return fail('A subscription is already running. Stop it first.');
    let variables: Record<string, unknown> | undefined;
    const maps = this.env.varMaps();
    const vtext = substitute(saved.body.variables || '', ...maps);
    if (vtext.missing.length) return fail(`Not subscribed: unresolved ${vtext.missing.map((v) => `{{${v}}}`).join(', ')} in Variables.`);
    if (vtext.text.trim()) {
      try { variables = JSON.parse(vtext.text); } catch { return fail('Not subscribed: Variables are not valid JSON.'); }
    }
    const q = substitute(saved.body.content || '', ...maps);
    if (q.missing.length) return fail(`Not subscribed: unresolved ${q.missing.map((v) => `{{${v}}}`).join(', ')} in the query.`);
    // http(s):// endpoint -> ws(s):// (same path); ws(s):// kept.
    const httpUrl = buildRequest({ ...saved, body: { type: 'none' } }, maps).url;
    if (!httpUrl) return fail('URL is empty.');
    const wsReq: ApiRequest = { ...saved, protocol: 'websocket', url: httpUrl.replace(/^http(s?):/i, 'ws$1:'), body: { type: 'none' } } as ApiRequest;
    if (!(await confirmHosts(this.ctx, [{ name: saved.name, request: wsReq }], maps))) return fail('Not subscribed: host not confirmed.');
    const timeoutMs = vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000);
    this.connecting = true;
    this.postStreamState();
    let prep;
    try {
      prep = await prepareStream(wsReq, maps, { timeoutMs, allowUnresolved: false, redactor: sessionRedactor, cache: sessionTokenCache, send: sendRequest });
    } finally {
      this.connecting = false;
    }
    if (!prep.ok) { this.pushEvent({ at: Date.now(), kind: 'error', text: sessionRedactor.redact(prep.error) }); this.postStreamState(); return; }
    this.streamInfo = { kind: 'graphql-ws', tlsOff: !prep.value.verifyTls };
    this.gqlWs?.dispose();
    const logGql = this.streamActivity(saved, 'GQL-SUB', prep.value.url);
    this.gqlWs = new GqlWsSession(sessionRedactor, {
      onEvent: (e) => this.pushEvent(e),
      onState: (st, info) => { logGql(st); this.streamState = st; if (info?.protocol) this.streamInfo.protocol = info.protocol; this.postStreamState(); },
    }, OWN_PANEL);
    this.gqlWs.start(prep.value, { query: q.text, ...(variables ? { variables } : {}) });
  }

  /** Activity entry for a stream: once when it opens, or once when it closes without opening (error). */
  private streamActivity(req: ApiRequest, method: string, url: string): (st: StreamState) => void {
    const started = Date.now();
    let logged = false;
    let opened = false;
    const env = this.env.active ?? null;
    return (st) => {
      if (logged) return;
      if (st === 'open') opened = true;
      if (st !== 'open' && !(st === 'closed' && !opened)) return;
      logged = true;
      void activityLog?.add({ at: new Date(started).toISOString(), file: this.file, name: req.name, method, url: sessionRedactor.redact(url), status: opened ? (method === 'SSE' || method === 'GRPC' ? 200 : 101) : 0, timeMs: Date.now() - started, error: !opened, env, source: 'stream' });
    };
  }

  private async connect(req: ApiRequest): Promise<void> {
    if (this.connecting || this.streamState === 'open' || this.streamState === 'connecting') return;
    const maps = this.env.varMaps();
    const built = buildRequest({ ...req, body: { type: 'none' } }, maps);
    if (!built.url) {
      void this.panel.webview.postMessage({ type: 'error', message: 'URL is empty.' });
      return;
    }
    let allowUnresolved = false;
    if (built.missingVars.length) {
      const msg = unresolvedMessage(built.missingVars, ...maps);
      const choice = await vscode.window.showWarningMessage(msg.replace(/; nothing was sent\.$/, '.'), { modal: true }, 'Connect anyway');
      if (choice !== 'Connect anyway') {
        void this.panel.webview.postMessage({ type: 'error', message: msg.replace(/nothing was sent/, 'not connected') });
        return;
      }
      allowUnresolved = true;
    }
    // Same host gate and trust store as HTTP sends; ws:// and wss:// are their own origins.
    if (!(await confirmHosts(this.ctx, [{ name: req.name, request: req }], maps))) {
      void this.panel.webview.postMessage({ type: 'error', message: 'Not connected: host not confirmed.' });
      return;
    }
    // gRPC mTLS: certificate files outside the workspace are confirmed like uploads.
    let readFile: FileReader | undefined;
    if (req.protocol === 'grpc' && req.settings?.clientCert) {
      readFile = await uploadReader(this.env.root, [{ name: req.name, request: req }], maps);
      if (!readFile) {
        void this.panel.webview.postMessage({ type: 'error', message: 'Not connected: certificate file outside the workspace not confirmed.' });
        return;
      }
    }
    this.connecting = true;
    this.postStreamState();
    const timeoutMs = vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000);
    let prep;
    try {
      prep = await prepareStream(req, maps, { timeoutMs, allowUnresolved, redactor: sessionRedactor, cache: sessionTokenCache, send: sendRequest, readFile });
    } finally {
      this.connecting = false;
    }
    if (!prep.ok) {
      this.pushEvent({ at: Date.now(), kind: 'error', text: sessionRedactor.redact(prep.error) });
      this.postStreamState();
      return;
    }
    const p = prep.value;
    if (req.protocol === 'grpc') return this.grpcInvoke(req, p, maps);
    const kind = req.protocol as 'websocket' | 'sse' | 'socketio';
    this.streamInfo = { kind, tlsOff: !p.verifyTls };
    const logOpen = this.streamActivity(req, kind === 'websocket' ? 'WS' : kind === 'sse' ? 'SSE' : 'SIO', p.url);
    if (!p.verifyTls) this.pushEvent({ at: Date.now(), kind: 'error', text: `\u26a0 ${TLS_OFF_WARNING}` });
    const handlers = {
      onEvent: (e: TimelineEvent) => this.pushEvent(e),
      onState: (st: StreamState, info?: { protocol?: string; status?: number }) => {
        logOpen(st);
        this.streamState = st;
        if (info?.protocol) this.streamInfo.protocol = info.protocol;
        this.postStreamState();
      },
    };
    this.sio?.dispose();
    this.sio = undefined;
    if (kind === 'socketio') {
      this.ws?.dispose();
      this.sse?.dispose();
      this.grpc?.dispose();
      const { SioSession } = await sioLib();
      this.sio = new SioSession(sessionRedactor, handlers, OWN_PANEL);
      this.sio.connect(p, req.socketio);
    } else if (kind === 'websocket') {
      this.sse?.dispose();
      this.ws?.dispose();
      this.ws = new WsSession(sessionRedactor, handlers, OWN_PANEL);
      this.ws.connect(p);
    } else {
      this.ws?.dispose();
      this.sse?.dispose();
      this.sse = new SseSession(sessionRedactor, handlers, OWN_PANEL);
      const st = req.settings ?? {};
      void this.sse.connect(p, st.maxRedirects ?? 10, st.followRedirects !== false);
    }
  }

  // ---------- gRPC ----------

  /** Schema (proto files or reflection) + target + metadata for a gRPC request, or an error. */
  private async grpcSchema(req: ApiRequest, p: { url: string; headers: [string, string][]; verifyTls: boolean; timeoutMs: number; tls?: { cert?: Buffer; key?: Buffer; ca?: Buffer } }, warn: (m: string) => void) {
    const { buildMetadata, credentialsFor, loadProtoFiles, parseGrpcUrl, reflect } = await grpcLib();
    const t = parseGrpcUrl(p.url);
    if (!t.ok) return { error: t.error };
    if (p.tls && !t.value.tls) return { error: 'A client certificate (mTLS) needs a grpcs:// URL.' };
    const creds = credentialsFor(t.value, p.verifyTls, p.tls);
    const md = buildMetadata(p.headers, warn);
    const g = req.grpc ?? { service: '', method: '' };
    if (g.protoFiles?.length) {
      if (!this.env.root) return { error: 'Open a workspace folder to use .proto files.' };
      const r = loadProtoFiles(this.env.root, g);
      return r.ok ? { target: t.value, creds, md, root: r.root, services: [] as string[] } : { error: r.error };
    }
    const r = await reflect(t.value, creds, md, p.timeoutMs, g.service || undefined);
    if (!r.ok) return { error: r.error };
    return { target: t.value, creds, md, root: r.root, services: r.services };
  }

  private async grpcInvoke(req: ApiRequest, p: { url: string; headers: [string, string][]; verifyTls: boolean; timeoutMs: number; tls?: { cert?: Buffer; key?: Buffer; ca?: Buffer } }, maps: VarMap[]): Promise<void> {
    const err = (text: string) => {
      this.pushEvent({ at: Date.now(), kind: 'error', text: sessionRedactor.redact(text) });
      this.postStreamState();
    };
    const g = req.grpc;
    if (!g?.service || !g.method) return err('Choose a service and method first (gRPC tab).');
    const raw = req.body.type === 'json' ? (req.body.content ?? '').trim() : '';
    const sub = substitute(raw || '{}', ...maps);
    if (sub.missing.length) return err(`Not sent: unresolved ${sub.missing.map((v) => `{{${v}}}`).join(', ')} in the message.`);
    let message: unknown;
    try {
      message = JSON.parse(sub.text);
    } catch (e) {
      return err(`Not sent: the message is not valid JSON (${(e as Error).message}).`);
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return err('Not sent: the message must be a JSON object.');
    const warn = (m: string) => this.pushEvent({ at: Date.now(), kind: 'info', text: `\u26a0 ${sessionRedactor.redact(m)}` });
    this.connecting = true;
    this.postStreamState();
    let s;
    try {
      s = await this.grpcSchema(req, p, warn);
    } finally {
      this.connecting = false;
    }
    if ('error' in s) return err(s.error ?? 'error');
    if (!s.root) return err('No schema: server reflection returned nothing for this service; add .proto files instead.');
    const { findMethod, GrpcSession: Session, validateMessage } = await grpcLib();
    const m = findMethod(s.root, g.service, g.method);
    if (!m.ok) return err(m.error);
    for (const w of validateMessage(m.value.requestType, message)) warn(w);
    this.streamInfo = { kind: 'grpc', tlsOff: !p.verifyTls, clientStreaming: m.value.clientStreaming };
    this.grpcMaps = maps;
    if (!p.verifyTls) this.pushEvent({ at: Date.now(), kind: 'error', text: `\u26a0 ${TLS_OFF_WARNING}` });
    this.ws?.dispose();
    this.sse?.dispose();
    this.sio?.dispose();
    this.grpc?.dispose();
    const logOpen = this.streamActivity(req, 'GRPC', p.url);
    this.grpc = new Session(sessionRedactor, {
      onEvent: (e) => this.pushEvent(e),
      onState: (st, info) => {
        logOpen(st);
        this.streamState = st;
        if (info?.protocol) this.streamInfo.protocol = info.protocol;
        this.postStreamState();
      },
    }, OWN_PANEL);
    this.grpc.start(s.target, s.creds, m.value, message as Record<string, unknown>, s.md, p.timeoutMs, g.compression, typedMessageMask([raw], maps));
  }

  /** grpc.health.v1 Check against the request's target, with the same host / certificate confirmations as Invoke. */
  private async grpcHealth(raw: unknown): Promise<void> {
    const ev = (kind: 'info' | 'error', text: string) => this.pushEvent({ at: Date.now(), kind, text: sessionRedactor.redact(text) });
    const req0 = this.save(raw);
    if (!req0 || req0.protocol !== 'grpc') return;
    let req: ApiRequest;
    try { req = resolveInherited(req0, this.file, this.env.apiDir); } catch (e) { return ev('error', `Folder settings: ${(e as Error).message}`); }
    const maps = this.env.varMaps();
    if (!(await confirmHosts(this.ctx, [{ name: req.name, request: req }], maps))) return ev('error', 'Health check: host not confirmed.');
    let readFile: FileReader | undefined;
    if (req.settings?.clientCert) {
      readFile = await uploadReader(this.env.root, [{ name: req.name, request: req }], maps);
      if (!readFile) return ev('error', 'Health check: certificate file outside the workspace not confirmed.');
    }
    const timeoutMs = vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000);
    const prep = await prepareStream(req, maps, { timeoutMs, redactor: sessionRedactor, cache: sessionTokenCache, send: sendRequest, readFile });
    if (!prep.ok) return ev('error', prep.error);
    const { buildMetadata, credentialsFor, healthCheck, parseGrpcUrl } = await grpcLib();
    const t = parseGrpcUrl(prep.value.url);
    if (!t.ok) return ev('error', t.error);
    const service = req.grpc?.service ?? '';
    ev('info', `health check ${service || '(whole server)'} on ${t.value.tls ? 'grpcs' : 'grpc'}://${t.value.address}`);
    const r = await healthCheck(t.value, credentialsFor(t.value, prep.value.verifyTls, prep.value.tls), buildMetadata(prep.value.headers, (w) => ev('info', `\u26a0 ${w}`)), prep.value.timeoutMs, service);
    if (r.ok) ev(r.status === 'SERVING' ? 'info' : 'error', `health: ${r.status}`);
    else ev('error', `health check failed: ${r.error}`);
  }

  /** List services/methods for the gRPC tab (same host gate as Invoke). */
  /**
   * List gRPC services/methods (reflection or proto files). Always answers the
   * webview (error included), echoing `seq` so a newer Refresh supersedes an
   * older one. `auto` (on open / target change) never prompts: an untrusted
   * host answers `needsConfirm` and waits for a manual Refresh.
   */
  private async grpcDescribe(raw: unknown, seq: unknown, auto: boolean): Promise<void> {
    const post = (o: Record<string, unknown>) => void this.panel.webview.postMessage({ type: 'grpcMethods', seq: typeof seq === 'number' ? seq : undefined, ...o });
    try {
      const req = auto ? normalizeRequest(raw) : this.save(raw);
      if (!req || req.protocol !== 'grpc') return post({ error: 'Not a gRPC request.' });
      const maps = this.env.varMaps();
      if (!req.grpc?.protoFiles?.length) {
        const reqs = [{ name: req.name, request: req }];
        if (auto && hostsNeedConfirmation(this.ctx, reqs, maps)) return post({ needsConfirm: true });
        if (!(await confirmHosts(this.ctx, reqs, maps))) return post({ error: 'Host not confirmed.' });
      }
      const timeoutMs = vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000);
      // mTLS: auto-describe never prompts, so it only reads certificate files inside the workspace.
      let readFile: FileReader | undefined;
      if (req.settings?.clientCert && this.env.root) readFile = auto ? makeFileReader(this.env.root, () => false) : await uploadReader(this.env.root, [{ name: req.name, request: req }], maps);
      if (req.settings?.clientCert && !readFile) return post({ error: 'Certificate file outside the workspace not confirmed.' });
      const prep = await prepareStream(req, maps, { timeoutMs, redactor: sessionRedactor, cache: sessionTokenCache, send: sendRequest, readFile });
      if (!prep.ok) return post({ error: sessionRedactor.redact(prep.error) });
      const warnings: string[] = [];
      const s = await this.grpcSchema({ ...req, grpc: { ...(req.grpc ?? { method: '' }), service: '' } }, prep.value, (m) => warnings.push(m));
      if ('error' in s) return post({ error: sessionRedactor.redact(s.error ?? 'error') });
      const { listMethods, reflect } = await grpcLib();
      let methods = s.root ? listMethods(s.root) : [];
      if (!s.root && s.services.length) {
        // Reflection: resolve each service (bounded) to list its methods.
        for (const svc of s.services.slice(0, 50)) {
          const r = await reflect(s.target, s.creds, s.md, prep.value.timeoutMs, svc);
          if (r.ok && r.root) methods.push(...listMethods(r.root).filter((x) => x.service === svc));
        }
      }
      methods = methods.filter((x, i, a) => a.findIndex((y) => y.service === x.service && y.method === x.method) === i);
      post({ methods, source: req.grpc?.protoFiles?.length ? 'proto files' : 'server reflection', warnings });
    } catch (e) {
      post({ error: sessionRedactor.redact((e as Error).message || String(e)) });
    }
  }

  /** Send a WebSocket text message. {{vars}} are substituted; unresolved ones block the send. */
  private wsSend(text: string): void {
    if (!this.ws || this.streamState !== 'open') {
      void this.panel.webview.postMessage({ type: 'error', message: 'Not connected. Press Connect first.' });
      return;
    }
    const maps = this.env.varMaps();
    const r = substitute(text, ...maps);
    if (r.missing.length) {
      void this.panel.webview.postMessage({ type: 'error', message: `Message not sent: unresolved ${r.missing.map((v) => `{{${v}}}`).join(', ')}.` });
      return;
    }
    // Secret-looking variables used in the message are masked in the timeline.
    const req = (() => {
      try {
        return readRequest(this.file);
      } catch {
        return undefined;
      }
    })();
    if (req) registerStreamSecrets({ ...req, body: { type: 'text', content: text } }, maps, [], sessionRedactor);
    // The timeline shows the message as typed; only secret variables it used are masked.
    const err = this.ws.send(r.text, typedMessageMask([text], maps));
    if (err) void this.panel.webview.postMessage({ type: 'error', message: err });
  }

  /** Emit a Socket.IO event. {{vars}} are substituted in the event name and payload; unresolved ones block the emit. */
  private async sioEmit(event: string, text: string, json: boolean): Promise<void> {
    const fail = (message: string) => void this.panel.webview.postMessage({ type: 'error', message });
    if (!this.sio || this.streamState !== 'open') return fail('Not connected. Press Connect first.');
    const maps = this.env.varMaps();
    const r = substitute(text, ...maps);
    const ev = substitute(event, ...maps);
    const missing = [...new Set([...ev.missing, ...r.missing])];
    if (missing.length) return fail(`Event not emitted: unresolved ${missing.map((v) => `{{${v}}}`).join(', ')}.`);
    const { checkEventName, emitPayload } = await sioLib();
    const bad = checkEventName(ev.text);
    if (bad) return fail(bad);
    const payload = emitPayload(r.text, json);
    if (!payload.ok) return fail(payload.error);
    const req = (() => {
      try {
        return readRequest(this.file);
      } catch {
        return undefined;
      }
    })();
    if (req) registerStreamSecrets({ ...req, body: { type: 'text', content: text } }, maps, [], sessionRedactor);
    const err = this.sio.emit(ev.text, payload.value, typedMessageMask([event, text], maps));
    if (err) fail(err);
  }

  private async onMessage(raw: unknown): Promise<void> {
    if (typeof raw !== 'object' || raw === null) return;
    const m = raw as { type?: unknown; name?: unknown; request?: unknown; index?: unknown; text?: unknown; names?: unknown; target?: unknown; event?: unknown; json?: unknown; id?: unknown; seq?: unknown; auto?: unknown; url?: unknown; contentType?: unknown };
    switch (m.type) {
      case 'ready': {
        const r = this.load();
        if (r) void this.panel.webview.postMessage({ type: 'load', request: r, file: this.relFile(), preRunTargets: this.preRunTargets(), inherited: this.inheritedInfo(r) });
        this.postEnv();
        if (this.timeline.length) void this.panel.webview.postMessage({ type: 'timeline', events: this.timeline });
        this.postStreamState();
        break;
      }
      case 'connect':
        await this.send(m.request);
        break;
      case 'disconnect':
        this.disconnect();
        break;
      case 'gqlSubscribe':
        await this.gqlSubscribe(m.request);
        break;
      case 'copyGrpcurl': {
        const saved = m.request ? this.save(m.request) : undefined;
        if (!saved || saved.protocol !== 'grpc') break;
        let r: ApiRequest;
        try { r = resolveInherited(saved, this.file, this.env.apiDir); } catch { r = saved; }
        const { toGrpcurl } = await import('../grpc/grpcurl');
        await vscode.env.clipboard.writeText(sessionRedactor.redact(toGrpcurl(r)));
        void vscode.window.showInformationMessage('Plainwire: copied as grpcurl ({{variables}} left unresolved, secrets never filled in).');
        break;
      }
      case 'grpcHealth':
        await this.grpcHealth(m.request);
        break;
      case 'grpcDescribe':
        await this.grpcDescribe(m.request, m.seq, m.auto === true);
        break;
      case 'grpcWrite':
      case 'grpcEnd': {
        const fail = (message: string) => void this.panel.webview.postMessage({ type: 'error', message });
        if (!this.grpc) { fail('No open client stream.'); break; }
        if (m.type === 'grpcEnd') { const e = this.grpc.end(); if (e) fail(e); break; }
        const sub = substitute(typeof m.text === 'string' && m.text.trim() ? m.text : '{}', ...this.grpcMaps);
        if (sub.missing.length) { fail(`Not sent: unresolved ${sub.missing.map((v) => `{{${v}}}`).join(', ')} in the message.`); break; }
        let msg: unknown;
        try { msg = JSON.parse(sub.text); } catch (e) { fail(`Not sent: the message is not valid JSON (${(e as Error).message}).`); break; }
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) { fail('Not sent: the message must be a JSON object.'); break; }
        const e = this.grpc.write(msg as Record<string, unknown>, typedMessageMask([String(m.text ?? '')], this.grpcMaps));
        if (e) fail(e);
        break;
      }
      case 'wsSend':
        if (typeof m.text === 'string') this.wsSend(m.text);
        break;
      case 'sioEmit':
        if (typeof m.event === 'string' && typeof m.text === 'string') await this.sioEmit(m.event, m.text, m.json === true);
        break;
      case 'wsPing': {
        const err = this.ws?.ping() ?? 'Not connected.';
        if (err) void this.panel.webview.postMessage({ type: 'error', message: err });
        break;
      }
      case 'clearTimeline':
        this.timeline = [];
        void this.panel.webview.postMessage({ type: 'timeline', events: [] });
        break;
      case 'save':
        this.save(m.request);
        break;
      case 'send':
        await this.send(m.request);
        break;
      case 'cancel':
        this.inflight?.abort();
        break;
      case 'history': {
        const idx = typeof m.index === 'number' && Number.isInteger(m.index) ? m.index : 0;
        const h = this.history[idx];
        if (h) void this.panel.webview.postMessage({ type: 'response', entry: h, history: this.historyItems(), selected: idx, missing: [] });
        break;
      }
      case 'graphqlSchema':
        await this.fetchSchema(m.request);
        break;
      case 'graphqlSchemaFile':
        await this.loadSchemaFile(m.request);
        break;
      case 'proxyInfo': {
        let line = 'No proxy configured: requests connect directly.';
        try {
          const r = normalizeRequest(m.request);
          line = r.protocol === 'websocket' || r.protocol === 'socketio' || r.protocol === 'grpc'
            ? 'The proxy is not used for WebSocket, Socket.IO or gRPC requests yet: they connect directly.'
            : proxyStatusLine(buildRequest(r, this.env.varMaps()).url, getProxyConfig());
        } catch { /* keep the default line */ }
        void this.panel.webview.postMessage({ type: 'proxyInfo', line: sessionRedactor.redact(line) });
        break;
      }
      case 'openProxySettings':
        await vscode.commands.executeCommand('plainwire.openProxySettings');
        break;
      case 'setProxyCredentials':
        await vscode.commands.executeCommand('plainwire.setProxyCredentials');
        break;
      case 'graphqlSchemaAuto':
        await this.autoFetchSchema(m.request);
        break;
      case 'graphqlSchemaCached':
        this.postCachedSchema(m.request);
        break;
      case 'autoHeaders':
        await this.postAutoHeaders(m.request);
        break;
      case 'cookies':
        await vscode.commands.executeCommand('plainwire.manageCookies');
        break;
      case 'pickFile': {
        // Only the chosen path goes back to the webview, never file contents.
        const root = this.env.root;
        const picked = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFiles: true, canSelectFolders: false, openLabel: 'Choose file', defaultUri: root ? vscode.Uri.file(root) : undefined });
        if (picked?.[0]) void this.panel.webview.postMessage({ type: 'pickedFile', target: m.target, path: storablePath(root, picked[0].fsPath) });
        break;
      }
      case 'addVariable':
        if (typeof m.name === 'string' && VAR_NAME_RE.test(m.name)) await vscode.commands.executeCommand('plainwire.addVariable', m.name);
        break;
      case 'switchEnv':
        await vscode.commands.executeCommand('plainwire.switchEnvironment');
        break;
      case 'openLink': {
        // Links from the Docs preview: http(s) only; VS Code asks before opening an external site.
        const url = typeof m.url === 'string' ? m.url : '';
        if (/^https?:\/\/[^\s]+$/i.test(url)) await vscode.env.openExternal(vscode.Uri.parse(url, true));
        break;
      }
      case 'openFile':
        await vscode.window.showTextDocument(vscode.Uri.file(this.file), { viewColumn: vscode.ViewColumn.Beside });
        break;
      case 'copyCurl':
        if (m.request) this.save(m.request);
        await vscode.commands.executeCommand('plainwire.copyAsCurl', { type: 'request', file: this.file });
        break;
      case 'loadTest':
        if (m.request) this.save(m.request);
        await vscode.commands.executeCommand('plainwire.loadTest', { type: 'request', file: this.file });
        break;
      case 'copySnippet':
        if (m.request) this.save(m.request);
        await vscode.commands.executeCommand('plainwire.copyAsSnippet', { type: 'request', file: this.file });
        break;
      case 'copy':
        if (typeof m.text === 'string') await vscode.env.clipboard.writeText(m.text);
        break;
      case 'saveResponse':
        if (typeof m.text === 'string') await this.saveResponse(m.text, typeof m.contentType === 'string' ? m.contentType : '');
        break;
      case 'clipboardRead': {
        let text = '';
        try { text = await vscode.env.clipboard.readText(); } catch { /* empty */ }
        void this.panel.webview.postMessage({ type: 'clipboardText', id: typeof m.id === 'number' ? m.id : 0, text });
        break;
      }
      case 'vars': {
        if (!Array.isArray(m.names)) break;
        const names = m.names.filter((n): n is string => typeof n === 'string' && VAR_NAME_RE.test(n));
        this.varNames = [...new Set(names)].slice(0, MAX_VAR_NAMES);
        this.postVars();
        break;
      }
    }
  }

  private html(): string {
    const w = this.panel.webview;
    const n = nonce();
    const js = w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'editor.js'));
    const cm = w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', 'bodyEditor.js'));
    const cmCss = w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', 'bodyEditor.css'));
    const worker = w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', 'editorWorker.js'));
    const base = w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'base.css'));
    const css = w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'editor.css'));
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${editorCsp(w.cspSource, n)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${cmCss}">
<link rel="stylesheet" href="${base}">
<link rel="stylesheet" href="${css}"><title>Request</title></head>
<body>
<div id="app"></div>
<script nonce="${n}" src="${cm}" data-worker="${worker}"></script>
<script nonce="${n}" src="${js}"></script>
</body></html>`;
  }
}


