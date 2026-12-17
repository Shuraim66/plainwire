/**
 * Shared send pipeline used by the editor (single send) and the collection
 * runner: build the request, obtain an OAuth2 client_credentials token when
 * the request uses one (memory cache, refresh on expiry, one retry on 401),
 * send, evaluate expect, and redact everything that leaves this module.
 *
 * No vscode import: unit-testable with an injected Sender.
 */
import { ApiRequest, clientCertProblem, isStreaming } from '../model/schema';
import { substitute, unresolvedMessage, VarMap } from '../model/variables';
import { buildRequest, BuiltRequest } from '../http/build';
import type { FileReader } from '../http/files';
import { ResponseData, Sender, SendOptions } from '../http/send';
import { CookieJar, maskSetCookie } from '../http/cookies';
import { buildRefresh, buildTokenRequest, fetchToken, TokenCache, tokenCacheKey, TokenResult } from './oauth2';
import { authorizeWithBrowser } from './authcode';
import { Redactor } from '../security/redact';
import { evaluateExpect, ExpectResult } from '../assert/evaluate';
import { evaluateCaptures } from '../assert/capture';
import { runScript, ScriptResult } from '../script/sandbox';
import { looksSecret } from '../model/variables';
import type { AssertionCheck } from '../assert/evaluate';
import { shouldRun, PreRunState } from '../prerun/prerun';
import { authenticateMessage, negotiateMessage, parseChallenge } from './ntlm';
import { digestAuthorization, digestUri, pickDigestChallenge, signAwsV4 } from './sign';

export interface ExecuteOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  cache: TokenCache;
  redactor: Redactor;
  /** Send even with unresolved {{vars}} (explicit user choice). Default: block, like the CLI. */
  allowUnresolved?: boolean;
  /** Also return rawResponse/rawUrl (unmasked). Only the editor's own response panel sets this. */
  keepRaw?: boolean;
  /** Cookie jar for the active environment (not used for OAuth2 token requests). */
  cookieJar?: CookieJar;
  onCookiesChanged?: () => void;
  /** Reads file uploads (form-data file fields, binary body). Without it such requests are not sent. */
  readFile?: FileReader;
  /**
   * Captured-variable store (memory only). Values from req.capture are written
   * here after a response is received; callers put the same object first in
   * `maps` so later requests resolve {{var}} from it.
   */
  captured?: VarMap;
  /**
   * OAuth2 authorization code support. Without it such requests are not sent
   * (CLI, tests). `refreshTokens` is SecretStorage in the extension.
   */
  /**
   * Enables "preRun": `load` reads a pre-run request by its path relative to
   * the requests folder (callers confine it to that folder); `state` keeps
   * last-run times for "once" / "everyMins" (memory only).
   */
  preRun?: { load: (rel: string) => ApiRequest; state: PreRunState; now?: () => number };
  /** NTLM: creates a one-connection keep-alive dispatcher (send.ts singleConnectionDispatcher). Without it NTLM requests are not sent. */
  ntlmDispatcher?: (verifyTls: boolean, tls?: SendOptions['tls']) => Promise<{ close?: () => Promise<void> }>;
  authCode?: {
    openBrowser: (url: string) => Promise<boolean>;
    refreshTokens?: RefreshTokenStore;
    waitMs?: number;
  };
}

/** Refresh tokens by token-cache key. Values are secrets: SecretStorage only. */
export interface RefreshTokenStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, token: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ExecuteResult {
  method: string;
  /** Final URL, redacted. */
  url: string;
  /** Unresolved {{vars}} (request and OAuth2 settings). */
  missingVars: string[];
  /** Redacted response (body, headers, error). For MCP, reports, logs, runner output. */
  response: ResponseData;
  /**
   * The response exactly as received (secrets NOT masked), and the final URL unmasked.
   * Only for the user's own response panel; never log, persist or hand it to an agent.
   */
  rawResponse?: ResponseData;
  rawUrl?: string;
  /** expect evaluation (status, assertions, maxTimeMs); strings redacted. */
  expect: ExpectResult;
  /** True when nothing was sent (unresolved OAuth2 settings or token failure). */
  notSent: boolean;
  /** Set when TLS verification was off for this request (settings.verifySsl false). Always shown. */
  tlsWarning?: string;
  /** Names of variables captured from this response (values never returned). */
  captured?: string[];
  /** console output of pre/post scripts, redacted, prefixed "[pre]"/"[post]". */
  scriptLogs?: string[];
  /** What the pre-run phase did (only when the request has "preRun" and the caller enabled it). */
  preRun?: PreRunReport;
}

export const TLS_OFF_WARNING = 'TLS certificate verification is OFF for this request (settings.verifySsl = false). Anyone on the network path could read or change this traffic.';

export function errorResponse(error: string, timeMs = 0): ResponseData {
  return { ok: false, status: 0, statusText: 'Error', timeMs, sizeBytes: 0, headers: [], contentType: '', body: '', binary: false, truncated: false, error };
}

function withBearer(built: BuiltRequest, token: string): BuiltRequest {
  const headers = built.headers.filter(([k]) => k.toLowerCase() !== 'authorization');
  headers.push(['Authorization', `Bearer ${token}`]);
  return { ...built, headers };
}

function redactResponse(r: ResponseData, redact: (s: string) => string): ResponseData {
  return {
    ...r,
    statusText: redact(r.statusText),
    // Set-Cookie values are secrets: masked here (the cookie jar UI can reveal them).
    headers: r.headers.map(([k, v]) => [k, k.toLowerCase() === 'set-cookie' ? maskSetCookie(redact(v)) : redact(v)]),
    body: redact(r.body),
    error: r.error === undefined ? undefined : redact(r.error),
  };
}

function mergedVars(maps: VarMap[]): Record<string, string> {
  const o: Record<string, string> = {};
  for (let i = maps.length - 1; i >= 0; i--) Object.assign(o, maps[i]);
  return o;
}

/** Apply script variable changes to the session store and the overlay map; register secret-looking values. */
function applyScriptVars(r: ScriptResult, overlay: VarMap, opts: ExecuteOptions): void {
  for (const [k, v] of Object.entries(r.set)) {
    overlay[k] = v;
    if (opts.captured) opts.captured[k] = v;
    if (looksSecret(k)) opts.redactor.add(v);
  }
  for (const k of r.unset) {
    delete overlay[k];
    if (opts.captured) delete opts.captured[k];
  }
}

function scriptChecks(phase: 'pre' | 'post', r: ScriptResult, redact: (s: string) => string): AssertionCheck[] {
  const out: AssertionCheck[] = r.tests.map((t) => ({ label: redact(`${phase === 'pre' ? 'pre-request' : 'post-request'} test: ${t.name}`), passed: t.passed, expected: 'pass', received: t.passed ? 'pass' : redact(t.error ?? 'failed') }));
  if (r.error !== undefined) out.push({ label: `${phase === 'pre' ? 'pre-request' : 'post-request'} script`, passed: false, expected: 'no error', received: redact(r.error) });
  return out;
}

/** Result of the pre-run phase (names are request paths; no values). */
export interface PreRunReport {
  cookiesCleared: boolean;
  ran: { request: string; status: number; passed: boolean; reason: string }[];
  skipped: { request: string; reason: string }[];
}

/**
 * Send one request: its pre-run requests first (when `opts.preRun` is given and
 * the request has "preRun"), then the request itself. See src/prerun/prerun.ts.
 */
export async function executeRequest(req: ApiRequest, maps: VarMap[], send: Sender, opts: ExecuteOptions): Promise<ExecuteResult> {
  const pr = req.preRun;
  if (!pr || !opts.preRun) return executeOne(req, maps, send, opts);
  const report: PreRunReport = { cookiesCleared: false, ran: [], skipped: [] };
  if (pr.clearCookies && opts.cookieJar) {
    opts.cookieJar.clear();
    opts.onCookiesChanged?.();
    report.cookiesCleared = true;
  }
  // Captures from pre-run requests must reach the main request: use the caller's
  // store (already first in maps) or a local one for this send.
  let captured = opts.captured;
  if (!captured) {
    captured = {};
    maps = [captured, ...maps];
  }
  const ctx = opts.preRun;
  const now = ctx.now ?? Date.now;
  const stop = (msg: string): ExecuteResult => {
    const r: ExecuteResult = { method: req.method, url: "", missingVars: [], response: errorResponse(opts.redactor.redact(msg)), expect: { passed: false, statusPassed: false, checks: [] }, notSent: true, preRun: report };
    return r;
  };
  for (const step of pr.steps) {
    const d = shouldRun(step, ctx.state, mergedVars(maps), now());
    if (!d.run) { report.skipped.push({ request: step.request, reason: d.reason }); continue; }
    let sub: ApiRequest;
    try { sub = ctx.load(step.request); } catch (e) { return stop(`Pre-run request ${step.request} could not be loaded: ${(e as Error).message}. Nothing was sent.`); }
    if (isStreaming(sub)) return stop(`Pre-run request ${step.request} is a ${(sub as { protocol?: string }).protocol} request; only HTTP and GraphQL requests can run before a send. Nothing was sent.`);
    // No preRun on the sub-request: nested pre-runs are not followed.
    const x = await executeOne(sub, maps, send, { ...opts, captured, preRun: undefined, allowUnresolved: false });
    ctx.state.set(step.request, now());
    if (x.notSent || x.response.error) {
      report.ran.push({ request: step.request, status: x.response.status, passed: false, reason: x.response.error ?? 'not sent' });
      return stop(`Pre-run request ${step.request} failed: ${x.response.error ?? 'not sent'}. The main request was not sent.`);
    }
    report.ran.push({ request: step.request, status: x.response.status, passed: x.expect.passed, reason: d.reason });
  }
  const r = await executeOne(req, maps, send, { ...opts, captured });
  r.preRun = report;
  return r;
}

async function executeOne(req: ApiRequest, maps: VarMap[], send: Sender, opts: ExecuteOptions): Promise<ExecuteResult> {
  const { redactor, cache } = opts;
  // Pre-request script: runs first; variables it sets win for this send and persist in the session store.
  const scriptLogs: string[] = [];
  let preChecks: AssertionCheck[] = [];
  let preError: string | undefined;
  if (req.scripts?.pre || req.scripts?.post) {
    for (const [k, v] of Object.entries(mergedVars(maps))) if (looksSecret(k) && v) redactor.add(v);
  }
  if (req.scripts?.pre) {
    const pv = buildRequest(req, maps, opts.readFile);
    const r = runScript(req.scripts.pre, { phase: 'pre', vars: mergedVars(maps), request: { method: pv.method, url: pv.url, headers: pv.headers, body: typeof pv.body === 'string' ? pv.body : '' } });
    const overlay: VarMap = {};
    applyScriptVars(r, overlay, opts);
    if (Object.keys(r.unset).length) maps = maps.map((m) => { const c = { ...m }; for (const k of r.unset) delete c[k]; return c; });
    maps = [overlay, ...maps];
    scriptLogs.push(...r.logs.map((l) => `[pre] ${redactor.redact(l)}`));
    preChecks = scriptChecks('pre', r, redactor.redact);
    if (r.error !== undefined) preError = redactor.redact(r.error);
  }
  const st = req.settings ?? {};
  const sendOpts: SendOptions = {
    timeoutMs: st.timeoutMs ?? opts.timeoutMs,
    signal: opts.signal,
    cookieJar: opts.cookieJar,
    onCookiesChanged: opts.onCookiesChanged,
    followRedirects: st.followRedirects !== false,
    maxRedirects: st.maxRedirects,
    verifyTls: st.verifySsl !== false,
  };
  let built = buildRequest(req, maps, opts.readFile);
  const missing = [...built.missingVars];
  const sub = (v: string | undefined) => {
    const r = substitute(v ?? '', ...maps);
    for (const m of r.missing) if (!missing.includes(m)) missing.push(m);
    return r.text;
  };
  // Signing auth and client certificate: resolve now so unresolved {{vars}} block the send.
  const a = req.auth;
  const aws = a.type === 'awsv4'
    ? { accessKeyId: sub(a.accessKeyId).trim(), secretAccessKey: sub(a.secretAccessKey), sessionToken: sub(a.sessionToken) || undefined, region: sub(a.region).trim(), service: sub(a.service).trim() }
    : undefined;
  const digest = a.type === 'digest' ? { username: sub(a.username), password: sub(a.password) } : undefined;
  const ntlm = a.type === 'ntlm' ? { username: sub(a.username), password: sub(a.password), domain: sub(a.domain), workstation: sub(a.workstation) } : undefined;
  const cc = st.clientCert;
  const ccPaths = cc ? { cert: sub(cc.cert).trim(), key: sub(cc.key).trim(), pfx: sub(cc.pfx).trim(), ca: sub(cc.ca).trim() } : undefined;
  const passphrase = cc?.passphrase ? sub(cc.passphrase) : undefined;
  // Register secrets before anything can echo them.
  for (const v of [aws?.secretAccessKey, aws?.sessionToken, digest?.password, ntlm?.password, passphrase]) if (v) redactor.add(v);
  const finish = (raw: ResponseData, notSent: boolean): ExecuteResult => {
    // Evaluate on the raw response, then redact the outputs (contract section 2).
    const ar = { status: raw.status, headers: raw.headers, bodyText: raw.body, timeMs: raw.timeMs, error: raw.error };
    // Captures first: secret values are registered before anything is redacted or returned.
    const cap = req.capture?.length ? evaluateCaptures(req.capture, notSent ? { ...ar, error: ar.error ?? 'not sent' } : ar) : undefined;
    if (cap) for (const v of cap.secrets) redactor.add(v);
    const expect = evaluateExpect(req.expect, ar, maps, redactor.redact);
    if (preChecks.length) {
      expect.checks.unshift(...preChecks);
      expect.passed = expect.passed && preChecks.every((c) => c.passed);
    }
    if (req.scripts?.post && !notSent) {
      const r = runScript(req.scripts.post, { phase: 'post', vars: mergedVars(maps), request: { method: built.method, url: built.url, headers: built.headers, body: typeof built.body === 'string' ? built.body : '' }, response: { status: raw.status, statusText: raw.statusText, timeMs: raw.timeMs, headers: raw.headers, body: raw.body } });
      applyScriptVars(r, {}, opts);
      scriptLogs.push(...r.logs.map((l) => `[post] ${redactor.redact(l)}`));
      const pc = scriptChecks('post', r, redactor.redact);
      expect.checks.push(...pc);
      expect.passed = expect.passed && pc.every((c) => c.passed);
    }
    if (cap) {
      expect.checks.push(...cap.checks.map((c) => ({ ...c, received: redactor.redact(c.received) })));
      expect.passed = expect.passed && cap.passed;
      if (opts.captured) Object.assign(opts.captured, cap.vars);
    }
    const r: ExecuteResult = { method: built.method, url: redactor.redact(built.url), missingVars: missing, response: redactResponse(raw, redactor.redact), expect, notSent };
    if (opts.keepRaw) { r.rawResponse = raw; r.rawUrl = built.url; }
    if (cap && Object.keys(cap.vars).length) r.captured = Object.keys(cap.vars);
    if (st.verifySsl === false) r.tlsWarning = TLS_OFF_WARNING;
    if (scriptLogs.length) r.scriptLogs = scriptLogs;
    return r;
  };

  // Decision (docs/SCRIPTING.md): a pre-request script error stops the send, like an unresolved variable.
  if (preError !== undefined) return finish(errorResponse(`Pre-request script failed: ${preError}. Nothing was sent.`), true);
  if (missing.length && !opts.allowUnresolved) return finish(errorResponse(unresolvedMessage(missing, ...maps)), true);
  if (built.fileError) return finish(errorResponse(`${built.fileError} Nothing was sent.`), true);
  if (ccPaths && cc) {
    const problem = clientCertProblem(cc);
    if (problem) return finish(errorResponse(`Client certificate settings: ${problem}. Nothing was sent.`), true);
    if (!opts.readFile) return finish(errorResponse('Client certificate files can only be read when sending from the editor, the runner or the CLI. Nothing was sent.'), true);
    const tls: NonNullable<SendOptions['tls']> = {};
    try {
      for (const k of ['cert', 'key', 'pfx', 'ca'] as const) if (ccPaths[k]) tls[k] = opts.readFile(ccPaths[k]).data;
    } catch (e) {
      return finish(errorResponse(`Client certificate: ${(e as Error).message} Nothing was sent.`), true);
    }
    if (passphrase) tls.passphrase = passphrase;
    sendOpts.tls = tls;
  }
  if (aws) {
    if (!aws.accessKeyId || !aws.secretAccessKey || !aws.region || !aws.service) return finish(errorResponse('AWS Signature v4 needs an access key ID, secret access key, region and service. Nothing was sent.'), true);
    try {
      built = await signAwsV4(built, aws);
    } catch (e) {
      return finish(errorResponse(`AWS Signature v4 signing failed: ${(e as Error).message} Nothing was sent.`), true);
    }
    return finish(await send(built, sendOpts), false);
  }
  if (ntlm) {
    if (built.headers.some(([k]) => k.toLowerCase() === 'authorization')) return finish(errorResponse('NTLM auth: remove the Authorization header (NTLM sets it). Nothing was sent.'), true);
    if (!opts.ntlmDispatcher) return finish(errorResponse('NTLM auth needs a dedicated connection and is not available here (VS Code editor and runner only). Nothing was sent.'), true);
    let d: { close?: () => Promise<void> };
    try { d = await opts.ntlmDispatcher(sendOpts.verifyTls !== false, sendOpts.tls); } catch (e) { return finish(errorResponse(`NTLM: ${(e as Error).message} Nothing was sent.`), true); }
    try {
      // Same connection for all legs; redirects are not followed between legs.
      const leg = { ...sendOpts, tls: undefined, dispatcher: d, followRedirects: false };
      const first = await send({ ...built, headers: [...built.headers, ['Authorization', `NTLM ${negotiateMessage()}`]] }, leg);
      if (first.error || first.status !== 401) return finish(first, false);
      const ch = parseChallenge(first.headers.filter(([k]) => k.toLowerCase() === 'www-authenticate').map(([, v]) => v));
      if ('error' in ch) return finish({ ...first, error: `NTLM: ${ch.error}.` }, false);
      const t3 = authenticateMessage(ch, ntlm.username, ntlm.password, ntlm.domain, ntlm.workstation);
      const second = await send({ ...built, headers: [...built.headers, ['Authorization', `NTLM ${t3}`]] }, { ...leg, followRedirects: sendOpts.followRedirects });
      return finish({ ...second, timeMs: second.timeMs + first.timeMs }, false);
    } finally {
      void d.close?.().catch(() => undefined);
    }
  }
  if (digest) {
    const userAuth = built.headers.some(([k]) => k.toLowerCase() === 'authorization');
    const first = await send(built, sendOpts);
    if (userAuth || first.status !== 401 || first.error) return finish(first, false);
    const ch = pickDigestChallenge(first.headers.filter(([k]) => k.toLowerCase() === 'www-authenticate').map(([, v]) => v));
    if (!ch) return finish(first, false);
    const value = digestAuthorization(ch, digest.username, digest.password, built.method, digestUri(built.url));
    const second = await send({ ...built, headers: [...built.headers, ['Authorization', value]] }, sendOpts);
    return finish({ ...second, timeMs: second.timeMs + first.timeMs }, false);
  }
  if (req.auth.type !== 'oauth2') return finish(await send(built, sendOpts), false);

  const tok = buildTokenRequest(req.auth, maps);
  for (const m of tok.missingVars) if (!missing.includes(m)) missing.push(m);
  if (tok.missingVars.length) {
    // Not registered as a secret: the value still holds a literal {{placeholder}} and nothing is sent.
    return finish(errorResponse(`oauth2 settings use unresolved variables: ${tok.missingVars.map((v) => `{{${v}}}`).join(', ')}; nothing was sent`), true);
  }
  // Register the resolved client secret before anything can echo it.
  redactor.add(tok.resolved.clientSecret);
  if (!tok.url) return finish(errorResponse('oauth2 token URL is empty; nothing was sent'), true);
  const key = tokenCacheKey(tok);

  const isCode = req.auth.grant === 'authorization_code';
  const fetchOpts = { timeoutMs: opts.timeoutMs, signal: opts.signal, redactor };
  const obtain = async (): Promise<{ token: string } | { error: string }> => {
    const cached = cache.get(key);
    if (cached) {
      redactor.add(cached);
      return { token: cached };
    }
    let r: TokenResult;
    if (!isCode) r = await fetchToken(tok, send, fetchOpts);
    else {
      const store = opts.authCode?.refreshTokens;
      const rt = store ? await store.get(key) : undefined;
      r = { ok: false, error: '' };
      if (rt) {
        redactor.add(rt);
        r = await fetchToken(buildRefresh(tok, rt), send, fetchOpts);
        if (!r.ok) await store?.delete(key);
      }
      if (!r.ok) {
        if (!opts.authCode) return { error: 'oauth2 authorization code needs a browser sign-in; send this request from the VS Code editor or Run Collection (the CLI cannot sign in); nothing was sent' };
        r = await authorizeWithBrowser(tok, { openBrowser: opts.authCode.openBrowser, send, redactor, timeoutMs: opts.timeoutMs, signal: opts.signal, waitMs: opts.authCode.waitMs });
      }
      if (r.ok && r.refreshToken) await store?.set(key, r.refreshToken);
    }
    if (!r.ok) return { error: r.error };
    cache.set(key, r.token, r.expiresIn);
    return { token: r.token };
  };

  let t = await obtain();
  if ('error' in t) return finish(errorResponse(t.error), true);
  let res = await send(withBearer(built, t.token), sendOpts);
  if (res.status === 401 && !res.error) {
    // Token rejected (revoked or expired early): drop it, fetch a fresh one, retry once.
    cache.delete(key);
    t = await obtain();
    if ('error' in t) return finish(errorResponse(t.error, res.timeMs), false);
    res = await send(withBearer(built, t.token), sendOpts);
  }
  return finish(res, false);
}
