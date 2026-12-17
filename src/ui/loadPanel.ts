/**
 * Load test panel: pick VUs / duration / rate cap, confirm non-loopback hosts
 * (same rule and caps as `plainwire load`), live chart, summary, Stop.
 */
import * as vscode from 'vscode';
import { LOAD_CAPS } from '../load/caps';
import { highLoadWarning, LoadProfile, PROFILE_KINDS, ProfileKind, schedule, validateProfile } from '../load/profile';
import { getActivityLog } from './editorPanel';
import { LoadReport, LoadSample, needsConfirmation, runLoad, targetOrigins } from '../load/engine';
import { RunItem } from '../runner/runner';
import { sendRequest } from '../http/send';
import { sessionRedactor } from '../security/redact';
import { isStreaming } from '../model/schema';
import { prepareStream } from '../stream/prepare';
import { EnvManager } from './env';
import { uploadReader } from './uploads';
import { nonce } from './util';
import { historyEntry, historySummaries, pushHistory, validHistory } from '../load/history';
import { isLoopbackHost } from '../load/caps';
import { WS_LOAD_CAPS, WsLoadSettings, WsLoadSample, validateWsSettings, wsPlannedRate } from '../load/wsEngine';
import { ApiRequest } from '../model/schema';
import { sessionTokenCache } from '../auth/oauth2';

const HISTORY_KEY = 'plainwire.loadHistory';
import { loadCsp } from './csp';

export class LoadPanel {
  private panel: vscode.WebviewPanel;
  private running = false;
  private stopRequested = false;
  /** A single WebSocket request: virtual users are connections (src/load/wsEngine). */
  private readonly wsRequest: ApiRequest | undefined;

  constructor(private ctx: vscode.ExtensionContext, private env: EnvManager, private title: string, private items: RunItem[]) {
    this.wsRequest = wsLoadTarget(items);
    this.panel = vscode.window.createWebviewPanel('plainwire.load', `Load: ${title}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')],
    });
    this.panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'icon.png');
    this.panel.webview.html = this.html();
    this.panel.onDidDispose(() => { this.stopRequested = true; });
    this.panel.webview.onDidReceiveMessage((m) => void this.onMessage(m));
  }

  private post(m: Record<string, unknown>): void {
    void this.panel.webview.postMessage(m);
  }

  private async onMessage(raw: unknown): Promise<void> {
    if (typeof raw !== 'object' || raw === null) return;
    const m = raw as { type?: unknown; profile?: unknown; seq?: unknown };
    if (m.type === 'ready') {
      const runnable = this.items.filter((i) => i.request && !isStreaming(i.request)).length;
      if (this.wsRequest) {
        this.post({ type: 'init', mode: 'websocket', title: this.title, env: this.env.active ?? null, requests: 1, skipped: 0, caps: LOAD_CAPS, wsCaps: WS_LOAD_CAPS, defaultMessage: defaultWsMessage(this.wsRequest) });
      } else this.post({ type: 'init', title: this.title, env: this.env.active ?? null, requests: runnable, skipped: this.items.length - runnable, caps: LOAD_CAPS });
      this.postHistory();
    } else if (m.type === 'openHistory') {
      const id = String((raw as { id?: unknown }).id ?? '');
      const e = this.history().find((x) => x.id === id);
      if (e) this.post({ type: 'historyDetail', id, entry: { ...e, detail: undefined }, detail: e.detail ?? null });
    } else if (m.type === 'deleteHistory') {
      const ids = Array.isArray((raw as { ids?: unknown }).ids) ? ((raw as { ids: unknown[] }).ids).map(String) : [];
      const all = (raw as { all?: unknown }).all === true;
      await this.ctx.workspaceState.update(HISTORY_KEY, all ? [] : this.history().filter((e) => !ids.includes(e.id)));
      this.postHistory();
    } else if (m.type === 'check') {
      const p = toProfile(m.profile);
      if (this.wsRequest) {
        const ws = toWsSettings((raw as { ws?: unknown }).ws);
        const error = !p ? 'Invalid load settings.' : uiMessage(validateProfile(p), true) ?? (ws ? validateWsSettings(ws) : 'Invalid WebSocket settings.');
        this.post({ type: 'checked', seq: m.seq, error: error ?? '', warning: p && ws && !error ? wsLoadWarning(p, ws) ?? '' : '', totalSeconds: p && !error ? schedule(p).totalSeconds : 0 });
        return;
      }
      const error = p ? uiMessage(validateProfile(p)) : 'Invalid load settings.';
      this.post({ type: 'checked', seq: m.seq, error: error ?? '', warning: p && !error ? highLoadWarning(p.vus) ?? '' : '', totalSeconds: p && !error ? schedule(p).totalSeconds : 0 });
    } else if (m.type === 'stop') {
      this.stopRequested = true;
    } else if (m.type === 'start') {
      const p = toProfile(m.profile);
      if (p && this.wsRequest) {
        const ws = toWsSettings((raw as { ws?: unknown }).ws);
        if (ws) await this.startWs(this.wsRequest, p, ws);
        else this.post({ type: 'error', message: 'Invalid WebSocket settings.' });
      } else if (p) await this.start(p);
    }
  }

  private history() {
    return validHistory(this.ctx.workspaceState.get(HISTORY_KEY));
  }

  private postHistory(): void {
    // Summaries only; a run's chart and tables are sent when its row is opened.
    this.post({ type: 'history', entries: historySummaries(this.history()) });
  }

  private async start(p: LoadProfile): Promise<void> {
    if (this.running) return;
    const fail = (message: string) => this.post({ type: 'error', message });
    const bad = uiMessage(validateProfile(p));
    if (bad) return fail(bad);
    const sched = schedule(p);
    const maps = this.env.fileVarMaps();
    const t = targetOrigins(this.items, maps);
    if ('error' in t) return fail(sessionRedactor.redact(t.error));
    if (!t.origins.length) return fail('Nothing to load-test: no HTTP requests here (SSE, Socket.IO and gRPC are skipped; open a single WebSocket request to load-test it).');
    const need = needsConfirmation(t.origins);
    const high = highLoadWarning(sched.maxVus);
    // Non-loopback hosts are always confirmed; above the high-load VU count every run is confirmed, loopback included.
    if (need.length || high) {
      const ok = need.length ? 'I own or may load-test these hosts' : 'Run the high-load test';
      const what = p.kind === 'fixed' && p.iterations !== undefined
        ? `${p.vus} VU${p.vus === 1 ? '' : 's'} for ${p.iterations} iterations`
        : `${p.kind === 'fixed' ? '' : p.kind + ' profile, '}up to ${sched.maxVus} VU${sched.maxVus === 1 ? '' : 's'} for ${Math.round(sched.totalSeconds)}s`;
      const pick = await vscode.window.showWarningMessage(
        `Load test: ${what}${p.rps ? `, at most ${p.rps} req/s` : ', no rate cap'} will send to:\n\n${t.origins.join('\n')}\n\n${high ? high + '\n\n' : ''}This generates load. Only run it against hosts you own or are allowed to test.`,
        { modal: true }, ok);
      if (pick !== ok) return fail('Not confirmed; nothing was sent.');
    }
    const sendable = this.items.flatMap((it) => (it.request && !isStreaming(it.request) ? [{ name: it.label, request: it.request }] : []));
    const readFile = await uploadReader(this.env.root, sendable, maps);
    if (!readFile) return fail('Cancelled: file outside the workspace not confirmed; nothing was sent.');
    this.running = true;
    this.stopRequested = false;
    this.post({ type: 'started', totalSeconds: sched.totalSeconds, maxVus: sched.maxVus, origins: t.origins });
    let report: LoadReport;
    const samples: LoadSample[] = [];
    try {
      report = await runLoad(this.items, {
        ...p, maps, send: sendRequest, allowedOrigins: t.origins,
        timeoutMs: vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000),
        redactor: sessionRedactor, readFile,
        shouldStop: () => this.stopRequested,
        onSample: (s) => { samples.push(s); this.post({ type: 'sample', sample: s }); },
      });
    } catch (e) {
      this.running = false;
      return fail(sessionRedactor.redact((e as Error).message));
    }
    this.running = false;
    // One Activity entry per load run (not per request: a run can send up to 1,000,000).
    const first = this.items.find((i) => i.request && !isStreaming(i.request));
    if (first) void getActivityLog()?.add({ at: new Date().toISOString(), file: first.file, name: `Load: ${this.title} (${report.requests} requests, ${report.vus} VUs)`, method: 'LOAD', url: '', status: report.errors ? 0 : 200, timeMs: report.latencyMs.mean, error: report.errors + (report.failedChecks ?? 0) > 0, env: this.env.active ?? null, source: 'load' });
    const shown: LoadReport = { ...report, topErrors: report.topErrors.map((x) => ({ ...x, reason: sessionRedactor.redact(x.reason) })) };
    this.post({ type: 'report', report: shown });
    // Saved per workspace (VS Code workspace storage, not the repo) for History / Compare, with the
    // chart samples and tables (capped, newest LOAD_HISTORY_DETAIL_MAX runs) so a row can be reopened.
    if (report.requests > 0) {
      const entry = historyEntry(shown, this.title, this.env.active ?? null, t.origins.map((o) => sessionRedactor.redact(o)), new Date(), samples);
      await this.ctx.workspaceState.update(HISTORY_KEY, pushHistory(this.ctx.workspaceState.get(HISTORY_KEY), entry));
      this.postHistory();
    }
  }

  private async startWs(req: ApiRequest, p0: LoadProfile, ws: WsLoadSettings): Promise<void> {
    if (this.running) return;
    const fail = (message: string) => this.post({ type: 'error', message });
    const p: LoadProfile = { ...p0, iterations: undefined, thinkTimeMs: undefined };
    const bad = uiMessage(validateProfile(p), true) ?? validateWsSettings(ws);
    if (bad) return fail(bad);
    const sched = schedule(p);
    const maps = this.env.fileVarMaps();
    const timeoutMs = vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000);
    if (req.settings?.clientCert) return fail('Client certificates are not supported for WebSocket load tests.');
    const prep = await prepareStream(req, maps, { timeoutMs, allowUnresolved: false, redactor: sessionRedactor, cache: sessionTokenCache, send: sendRequest });
    if (!prep.ok) return fail(sessionRedactor.redact(prep.error));
    let u: URL;
    try { u = new URL(prep.value.url); } catch { return fail('The WebSocket URL is not valid.'); }
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return fail('Only ws:// and wss:// URLs can be load-tested.');
    const origin = sessionRedactor.redact(`${u.protocol}//${u.host}`);
    const high = wsLoadWarning(p, ws);
    if (!isLoopbackHost(u.hostname) || sched.maxVus > LOAD_CAPS.warnVus) {
      const ok = isLoopbackHost(u.hostname) ? 'Run the high-load test' : 'I own or may load-test this host';
      const rate = ws.message ? `, one message every ${ws.sendIntervalMs} ms per connection${p.rps ? ` (at most ${p.rps} msg/s in total)` : ''}` : ', connect only';
      const pick = await vscode.window.showWarningMessage(
        `WebSocket load test: ${p.kind === 'fixed' ? '' : p.kind + ' profile, '}up to ${sched.maxVus} connection${sched.maxVus === 1 ? '' : 's'} for ${Math.round(sched.totalSeconds)}s${rate} to:\n\n${origin}\n\n${high ? high + '\n\n' : ''}This generates load. Only run it against hosts you own or are allowed to test.`,
        { modal: true }, ok);
      if (pick !== ok) return fail('Not confirmed; nothing was sent.');
    }
    this.running = true;
    this.stopRequested = false;
    this.post({ type: 'started', totalSeconds: sched.totalSeconds, maxVus: sched.maxVus, origins: [origin] });
    const samples: WsLoadSample[] = [];
    let report;
    try {
      const { runWsLoad } = await import('../load/wsEngine');
      report = await runWsLoad({
        profile: p, settings: ws, target: prep.value, maps, redactor: sessionRedactor,
        shouldStop: () => this.stopRequested,
        onSample: (s) => { samples.push(s); this.post({ type: 'sample', sample: s }); },
      });
    } catch (e) {
      this.running = false;
      return fail(sessionRedactor.redact((e as Error).message));
    }
    this.running = false;
    const item = this.items[0];
    void getActivityLog()?.add({ at: new Date().toISOString(), file: item.file, name: `Load (WebSocket): ${this.title} (${report.ws.connectionsOpened} connections, ${report.ws.sent} sent, ${report.ws.received} received)`, method: 'LOAD', url: '', status: report.errors ? 0 : 101, timeMs: report.latencyMs.mean, error: report.errors + report.ws.disconnects > 0, env: this.env.active ?? null, source: 'load' });
    const shown = { ...report, topErrors: report.topErrors.map((x) => ({ ...x, reason: sessionRedactor.redact(x.reason) })) };
    this.post({ type: 'report', report: shown });
    if (report.ws.connectionsOpened > 0 || report.errors > 0) {
      const entry = historyEntry(shown, this.title, this.env.active ?? null, [origin], new Date(), samples);
      await this.ctx.workspaceState.update(HISTORY_KEY, pushHistory(this.ctx.workspaceState.get(HISTORY_KEY), entry));
      this.postHistory();
    }
  }

  private html(): string {
    const w = this.panel.webview;
    const n = nonce();
    const u = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'media', f));
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${loadCsp(w.cspSource, n)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${u('base.css')}"><link rel="stylesheet" href="${u('load.css')}"><title>Load test</title></head>
<body><div id="app"></div><script nonce="${n}" src="${u('load.js')}"></script></body></html>`;
  }
}

/** Panel title for a load run: the node name, else the request's own name, else the file name. Never "undefined". */
export function loadTitle(nodeName: unknown, items: { file: string; request?: { name?: unknown } }[], file?: string): string {
  if (typeof nodeName === 'string' && nodeName.trim()) return nodeName.trim();
  const own = items.length === 1 ? items[0].request?.name : undefined;
  if (typeof own === 'string' && own.trim()) return own.trim();
  const f = file ?? items[0]?.file ?? '';
  const base = f.split(/[\\/]/).pop()?.replace(/\.json$/, '') ?? '';
  return base || 'request';
}

/** Coerce the webview's profile object (untrusted) into a LoadProfile, or undefined. */
export function toProfile(raw: unknown): LoadProfile | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const kind = (typeof r.kind === 'string' && (PROFILE_KINDS as string[]).includes(r.kind) ? r.kind : 'invalid') as ProfileKind;
  const num = (k: string) => (typeof r[k] === 'number' ? (r[k] as number) : r[k] === undefined ? undefined : NaN);
  const p: LoadProfile = { kind, vus: num('vus') ?? NaN, durationSeconds: num('durationSeconds') ?? NaN, rps: num('rps') ?? 0 };
  for (const k of ['rampUpSeconds', 'rampDownSeconds', 'baseVus', 'iterations', 'thinkTimeMs', 'p95ThresholdMs'] as const) {
    const v = num(k);
    if (v !== undefined) p[k] = v;
  }
  return p;
}

/** The WebSocket request of a single-request load run, else undefined (HTTP load test). */
export function wsLoadTarget(items: RunItem[]): ApiRequest | undefined {
  return items.length === 1 && items[0].request?.protocol === 'websocket' ? items[0].request : undefined;
}

/** Default message template: the request's saved message, else a small JSON ping with a unique id. */
export function defaultWsMessage(req: ApiRequest): string {
  const c = req.body?.type !== 'none' && typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  return c || '{"type":"ping","id":"{{$uuid}}"}';
}

/** Coerce the webview's WebSocket settings (untrusted). */
export function toWsSettings(raw: unknown): WsLoadSettings | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.message !== 'string' || typeof r.sendIntervalMs !== 'number') return undefined;
  const out: WsLoadSettings = { message: r.message, sendIntervalMs: r.sendIntervalMs, expectEcho: r.expectEcho === true };
  if (typeof r.echoTimeoutMs === 'number') out.echoTimeoutMs = r.echoTimeoutMs;
  return out;
}

/** High-load warning for a WebSocket run: more than warnVus connections, or a high planned message rate. */
export function wsLoadWarning(p: LoadProfile, ws: WsLoadSettings): string | undefined {
  const max = schedule(p).maxVus;
  const parts: string[] = [];
  if (max > LOAD_CAPS.warnVus) parts.push(`High load: ${max} connections (more than ${LOAD_CAPS.warnVus}). Only run this against hosts you own or are allowed to test; it can overload a small server.`);
  if (ws.message) {
    const planned = wsPlannedRate(max, ws.sendIntervalMs);
    const cap = p.rps > 0 ? p.rps : LOAD_CAPS.maxRps;
    if (planned > cap) parts.push(`${max} connections every ${ws.sendIntervalMs} ms ask for ${planned} msg/s; the total is capped at ${cap} msg/s, extra sends are skipped.`);
  }
  return parts.length ? parts.join(' ') : undefined;
}

/** CLI flag names in validation messages, worded for the panel (connections for a WebSocket run). */
export function uiMessage(msg: string | undefined, ws = false): string | undefined {
  if (!msg) return undefined;
  if (ws) msg = msg.replace('--base-vus', 'Base connections').replace('to --vus', 'to connections').replace('--vus', 'Connections').replace('--rps', 'Message rate cap');
  return msg
    .replace('--profile', 'Profile').replace('--vus', 'VUs').replace('--ramp-up', 'Ramp-up').replace('--ramp-down', 'ramp-down')
    .replace('--duration (hold)', 'hold').replace('--duration', 'Duration').replace('--base-vus', 'Base VUs').replace('--iterations', 'Iterations')
    .replace('--think-time', 'Think time').replace('--rps', 'Rate cap').replace('--threshold-p95', 'p95 threshold').replace('to --vus', 'to VUs');
}
