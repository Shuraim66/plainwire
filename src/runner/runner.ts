/**
 * Sequential collection runner. Pure logic with an injected sender so it is
 * unit-testable and reusable by a future CLI (phase 2: Go CLI runner reads the
 * same request files and environments.json; this module documents the contract:
 * order = folder display order, pass = (expect.status or any 2xx) AND every
 * expect assertion AND maxTimeMs; see docs/SCHEMA_PRELAUNCH.md).
 */
import { ApiRequest, isStreaming } from '../model/schema';
import type { PreRunState } from '../prerun/prerun';
import { singleConnectionDispatcher } from '../http/send';
import type { PreRunReport } from '../auth/execute';
import { VarMap } from '../model/variables';
import { ResponseData, Sender } from '../http/send';
import { executeRequest, ExecuteOptions } from '../auth/execute';
import type { CookieJar } from '../http/cookies';
import type { FileReader } from '../http/files';
import { TokenCache } from '../auth/oauth2';
import { Redactor } from '../security/redact';
import { AssertionCheck, failingChecksMessage } from '../assert/evaluate';

export interface RunItem {
  file: string;
  /** Display path, e.g. "users/get-user". */
  label: string;
  request?: ApiRequest;
  loadError?: string;
}

export interface RunResult {
  label: string;
  file: string;
  method: string;
  url: string;
  status: number;
  expected: string;
  passed: boolean;
  /** Sent and the status matched (expect.status or 2xx). When passed is false but this is true, only assertions / scripts failed. */
  statusPassed?: boolean;
  timeMs: number;
  message?: string;
  /** Loud warning shown on the row whatever the outcome (TLS verification off). */
  warning?: string;
  /** WebSocket / SSE request: not run by the collection runner (counted neither as passed nor failed). */
  skipped?: boolean;
  /** Declarative assertion + maxTimeMs checks (omitted when the request has none). */
  assertions?: AssertionCheck[];
  /** console output of pre/post scripts (redacted, "[pre]"/"[post]" prefixed). */
  scriptLogs?: string[];
}

export interface RunSummary {
  results: RunResult[];
  passed: number;
  failed: number;
  /** WebSocket / SSE requests skipped. */
  skipped?: number;
  totalMs: number;
  cancelled: boolean;
}

export function checkStatus(req: ApiRequest, res: ResponseData): { passed: boolean; expected: string } {
  if (res.error) return { passed: false, expected: req.expect?.status ? String(req.expect.status) : '2xx' };
  if (req.expect?.status !== undefined) return { passed: res.status === req.expect.status, expected: String(req.expect.status) };
  return { passed: res.status >= 200 && res.status < 300, expected: '2xx' };
}

export async function runCollection(
  items: RunItem[],
  maps: VarMap[],
  send: Sender,
  opts: {
    timeoutMs?: number;
    isCancelled?: () => boolean;
    onResult?: (r: RunResult, index: number) => void;
    /** OAuth2 token cache; defaults to a fresh per-run cache. */
    tokenCache?: TokenCache;
    /** Secret redactor; defaults to a fresh per-run redactor. */
    redactor?: Redactor;
    /** Cookie jar for the active environment; cookies set by earlier requests are sent by later ones. */
    cookieJar?: CookieJar;
    onCookiesChanged?: () => void;
    /** Reads file uploads; see executeRequest. */
    readFile?: FileReader;
    /**
     * Captured variables (memory only); defaults to a fresh per-run map.
     * Resolved before `maps`; when maps[0] is this same object it is not added twice.
     */
    captured?: VarMap;
    /**
     * Called right before each HTTP request is sent, with the current maps
     * (captured values included). Return a reason to not send it. Used to
     * re-check host trust when a captured value changes a request's host.
     */
    beforeSend?: (req: ApiRequest, maps: VarMap[]) => Promise<string | undefined>;
    /** OAuth2 authorization code support (browser sign-in, refresh tokens). */
    authCode?: ExecuteOptions['authCode'];
    /**
     * Loads "preRun" requests (confined to the requests folder). Without it
     * preRun is ignored. "once"/"everyMins" state is per run unless given.
     */
    preRun?: { load: (rel: string) => ApiRequest; state?: PreRunState; now?: () => number };
  } = {},
): Promise<RunSummary> {
  const captured = opts.captured ?? {};
  if (maps[0] !== captured) maps = [captured, ...maps];
  const tokenCache = opts.tokenCache ?? new TokenCache();
  const redactor = opts.redactor ?? new Redactor();
  const results: RunResult[] = [];
  let cancelled = false;
  const started = Date.now();
  const preRun = opts.preRun ? { load: opts.preRun.load, state: opts.preRun.state ?? new Map(), now: opts.preRun.now } : undefined;
  /** beforeSend for the request and every pre-run request it may run (all steps, even ones that end up skipped). */
  const gate = async (req: ApiRequest): Promise<string | undefined> => {
    if (!opts.beforeSend) return undefined;
    if (preRun && req.preRun) {
      for (const st of req.preRun.steps) {
        let sub: ApiRequest;
        try { sub = preRun.load(st.request); } catch { continue; } // reported by executeRequest
        const b = await opts.beforeSend(sub, maps);
        if (b !== undefined) return `pre-run ${st.request}: ${b}`;
      }
    }
    return opts.beforeSend(req, maps);
  };
  for (let i = 0; i < items.length; i++) {
    if (opts.isCancelled?.()) {
      cancelled = true;
      break;
    }
    const it = items[i];
    let r: RunResult;
    let blocked: string | undefined;
    if (!it.request) {
      r = { label: it.label, file: it.file, method: '?', url: '', status: 0, expected: '-', passed: false, timeMs: 0, message: it.loadError ?? 'Could not load request' };
    } else if (isStreaming(it.request)) {
      const p = it.request.protocol;
      const kind = p === 'websocket' ? 'WebSocket' : p === 'grpc' ? 'gRPC' : p === 'socketio' ? 'Socket.IO' : 'SSE';
      r = { label: it.label, file: it.file, method: p === 'websocket' ? 'WS' : p === 'grpc' ? 'GRPC' : p === 'socketio' ? 'SIO' : 'SSE', url: redactor.redact(it.request.url), status: 0, expected: '-', passed: false, skipped: true, timeMs: 0, message: `SKIPPED: ${kind} requests are not run by the collection runner yet (open the request to connect).` };
    } else if ((blocked = await gate(it.request)) !== undefined) {
      r = { label: it.label, file: it.file, method: it.request.method, url: redactor.redact(it.request.url), status: 0, expected: '-', passed: false, timeMs: 0, message: redactor.redact(blocked) };
    } else {
      const x = await executeRequest(it.request, maps, send, { timeoutMs: opts.timeoutMs, cache: tokenCache, redactor, cookieJar: opts.cookieJar, onCookiesChanged: opts.onCookiesChanged, readFile: opts.readFile, captured, authCode: opts.authCode, preRun, ntlmDispatcher: singleConnectionDispatcher });
      const res = x.response;
      const check = checkStatus(it.request, res);
      const msgs: string[] = [];
      if (x.preRun && (x.preRun.ran.length || x.preRun.skipped.length || x.preRun.cookiesCleared)) msgs.push(preRunSummary(x.preRun));
      if (res.error) msgs.push(res.error);
      if (x.missingVars.length && !x.notSent) msgs.push(`unresolved: ${x.missingVars.map((v) => `{{${v}}}`).join(', ')}`);
      const failing = failingChecksMessage(x.expect.checks);
      if (failing) msgs.push(failing);
      r = {
        label: it.label,
        file: it.file,
        method: x.method,
        url: x.url,
        status: res.status,
        expected: check.expected,
        passed: x.expect.passed,
        statusPassed: !res.error && !x.notSent && x.expect.statusPassed,
        timeMs: res.timeMs,
        message: redactor.redact(msgs.join('; ')) || undefined,
      };
      if (x.expect.checks.length) r.assertions = x.expect.checks;
      if (x.tlsWarning) r.warning = x.tlsWarning;
      if (x.scriptLogs?.length) r.scriptLogs = x.scriptLogs;
    }
    results.push(r);
    opts.onResult?.(r, i);
  }
  const passed = results.filter((r) => r.passed).length;
  const skipped = results.filter((r) => r.skipped).length;
  return { results, passed, failed: results.length - passed - skipped, skipped, totalMs: Date.now() - started, cancelled };
}

/** One line: "pre-run: cookies cleared; ran auth/login.json (200); skipped x.json (already ran once)". */
export function preRunSummary(p: PreRunReport): string {
  const parts: string[] = [];
  if (p.cookiesCleared) parts.push('cookies cleared');
  for (const r of p.ran) parts.push(`ran ${r.request} (${r.status || 'not sent'})`);
  for (const s of p.skipped) parts.push(`skipped ${s.request} (${s.reason})`);
  return 'pre-run: ' + parts.join('; ');
}
