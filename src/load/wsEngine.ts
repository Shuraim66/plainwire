/**
 * WebSocket load test engine (no vscode import). Virtual users are
 * connections: each VU opens one WebSocket while the profile's target is above
 * its index, sends the message template every `sendIntervalMs`, and closes it
 * cleanly (1000) when the target drops below it or the run ends. The same
 * profiles as the HTTP load test (fixed / ramp / spike / peak, src/load/profile).
 *
 * Optional echo matching: a received message that equals (or contains) a
 * message this connection sent and is still waiting for counts as its echo;
 * echo latency is send-to-receive. Without echo matching, latency is the
 * connection (handshake) time.
 *
 * Caps: LOAD_CAPS.maxVus connections, maxDurationSeconds, a total message
 * rate cap (`rps`, token bucket with a 100 ms burst, at most LOAD_CAPS.maxRps msg/s; 0 = none but the hard cap
 * still applies), at most WS_LOAD_CAPS.maxConnectsPerSecond new connections a
 * second, LOAD_CAPS.maxRequests messages. Socket.IO and gRPC load are not
 * supported.
 */
import WebSocket from 'ws';
import { DYNAMIC_KEY, substitute, VarMap } from '../model/variables';
import { PreparedStream } from '../stream/prepare';
import { Redactor } from '../security/redact';
import { LOAD_CAPS, Latency, percentile, summarizeLatency } from './caps';
import { evaluateThreshold, LoadProfile, schedule, validateProfile, vusAt } from './profile';
import type { LoadReport, LoadSample } from './engine';

export const WS_LOAD_CAPS = {
  minSendIntervalMs: 10,
  maxSendIntervalMs: 60_000,
  maxConnectsPerSecond: 100,
  maxMessageBytes: 64 * 1024,
  /** Sent messages a connection keeps waiting for an echo. */
  maxPendingEchoes: 1000,
  defaultEchoTimeoutMs: 5000,
} as const;

export interface WsLoadSettings {
  /** Message template ({{vars}}, {{$uuid}}, {{$vu}}, {{$iteration}} = message number on this connection). Empty = connect only. */
  message: string;
  sendIntervalMs: number;
  expectEcho: boolean;
  echoTimeoutMs?: number;
}

export interface WsLoadStats {
  connectionsOpened: number;
  connectFailures: number;
  peakConnections: number;
  sent: number;
  received: number;
  sentPerSecond: number;
  receivedPerSecond: number;
  /** Connect failures + send failures + echo timeouts. */
  errors: number;
  /** Connections closed by the server or the network (not by this test). */
  disconnects: number;
  connectMs: Latency;
  expectEcho: boolean;
  echoMatched: number;
  echoTimeouts: number;
  echoMs?: Latency;
  sendIntervalMs: number;
  /** Sends skipped because the total message rate cap was reached. */
  rateSkipped: number;
}

export interface WsLoadSample extends LoadSample {
  /** Cumulative received messages. */
  received: number;
  /** Received messages per second in this bucket. */
  recvRate: number;
  /** Cumulative unexpected disconnects. */
  disconnects: number;
}

export interface WsLoadReport extends LoadReport {
  kind: 'websocket';
  ws: WsLoadStats;
}

export function validateWsSettings(s: WsLoadSettings): string | undefined {
  if (!Number.isInteger(s.sendIntervalMs) || s.sendIntervalMs < WS_LOAD_CAPS.minSendIntervalMs || s.sendIntervalMs > WS_LOAD_CAPS.maxSendIntervalMs) {
    return `Send interval must be ${WS_LOAD_CAPS.minSendIntervalMs} to ${WS_LOAD_CAPS.maxSendIntervalMs} ms`;
  }
  if (typeof s.message !== 'string') return 'Message must be text';
  if (Buffer.byteLength(s.message) > WS_LOAD_CAPS.maxMessageBytes) return `Message template must be at most ${WS_LOAD_CAPS.maxMessageBytes / 1024} KB`;
  if (s.expectEcho && !s.message) return 'Expect echo needs a message to send';
  if (s.echoTimeoutMs !== undefined && !(Number.isInteger(s.echoTimeoutMs) && s.echoTimeoutMs >= 100 && s.echoTimeoutMs <= 60_000)) return 'Echo timeout must be 100 to 60000 ms';
  return undefined;
}

/** Messages per second the settings ask for at a connection count (before the rate cap). */
export function wsPlannedRate(connections: number, sendIntervalMs: number): number {
  return Math.round((connections * 1000) / sendIntervalMs);
}

export interface WsLoadOptions {
  profile: LoadProfile;
  settings: WsLoadSettings;
  /** Prepared connection (URL, headers, subprotocols, TLS) from prepareStream. */
  target: PreparedStream;
  /** Variables for the message template. */
  maps: VarMap[];
  redactor?: Redactor;
  onSample?: (s: WsLoadSample) => void;
  shouldStop?: () => boolean;
  /** Test hook: create the socket. */
  connect?: (t: PreparedStream) => WebSocket;
}

interface Conn {
  ws: WebSocket;
  open: boolean;
  closingByUs: boolean;
  timer?: NodeJS.Timeout;
  msgNo: number;
  pending: { text: string; at: number }[];
}

function defaultConnect(p: PreparedStream): WebSocket {
  const headers: Record<string, string> = {};
  for (const [k, v] of p.headers) {
    if (/^(sec-websocket-(key|version|extensions|protocol)|connection|upgrade|host)$/i.test(k)) continue;
    headers[k] = headers[k] !== undefined ? `${headers[k]}, ${v}` : v;
  }
  return new WebSocket(p.url, p.subprotocols, {
    headers, handshakeTimeout: p.timeoutMs, rejectUnauthorized: p.verifyTls,
    followRedirects: false, maxPayload: 16 * 1024 * 1024, perMessageDeflate: false,
  });
}

/** Run a WebSocket load test. Throws on invalid settings. */
export async function runWsLoad(o: WsLoadOptions): Promise<WsLoadReport> {
  const p = { ...o.profile, iterations: undefined, thinkTimeMs: undefined };
  const bad = validateProfile(p) ?? validateWsSettings(o.settings);
  if (bad) throw new Error(bad);
  const st = o.settings;
  const redact = (o.redactor ?? new Redactor()).redact;
  const connectFn = o.connect ?? defaultConnect;
  const echoTimeout = st.echoTimeoutMs ?? WS_LOAD_CAPS.defaultEchoTimeoutMs;
  const sched = schedule(p);
  const begin = performance.now();
  const elapsedS = () => (performance.now() - begin) / 1000;
  const rateCap = p.rps > 0 ? p.rps : LOAD_CAPS.maxRps;
  // Token bucket: refills at rateCap/s, holds up to 100 ms worth (at least 1), so connections ticking together are not starved.
  const burst = Math.max(1, rateCap / 10);
  let tokens = burst;
  let refilledAt = begin;
  let nextConnect = begin;
  const connectGap = 1000 / WS_LOAD_CAPS.maxConnectsPerSecond;

  let stopped = false;
  let stoppedByUser = false;
  let stoppedAtCap = false;
  const conns: (Conn | undefined)[] = new Array(sched.maxVus).fill(undefined);
  const connecting = new Set<number>();
  /** Sockets this test is closing, until their close event. */
  const closing = new Set<Conn>();
  const connectLat: number[] = [];
  const echoLat: number[] = [];
  const reasons = new Map<string, number>();
  const closeCodes: Record<string, number> = {};
  let opened = 0, connectFailures = 0, peak = 0, sent = 0, received = 0, sendErrors = 0, disconnects = 0, echoMatched = 0, echoTimeouts = 0, rateSkipped = 0;
  let bucket = { sent: 0, recv: 0, err: 0, lat: [] as number[] };
  const fail = (reason: string) => {
    const r = redact(reason);
    reasons.set(r, (reasons.get(r) ?? 0) + 1);
  };
  const openCount = () => conns.filter((c) => c?.open).length;
  const errorsNow = () => connectFailures + sendErrors + echoTimeouts;

  const closeConn = (i: number, code = 1000) => {
    const c = conns[i];
    if (!c) return;
    c.closingByUs = true;
    if (c.timer) clearInterval(c.timer);
    c.timer = undefined;
    conns[i] = undefined;
    closing.add(c);
    try {
      if (c.ws.readyState === WebSocket.OPEN) c.ws.close(code, 'load test done');
      else if (c.ws.readyState === WebSocket.CONNECTING) c.ws.terminate();
    } catch { /* already gone */ }
  };

  const sendOne = (i: number, c: Conn) => {
    if (stopped || !c.open) return;
    const t = performance.now();
    // Total rate cap: over the cap, this connection skips this tick's message.
    tokens = Math.min(burst, tokens + ((t - refilledAt) / 1000) * rateCap);
    refilledAt = t;
    if (tokens < 1) { rateSkipped++; return; }
    tokens -= 1;
    if (sent >= LOAD_CAPS.maxRequests) { stopped = true; stoppedAtCap = true; return; }
    const vuMap: VarMap = { $vu: String(i + 1), $iteration: String(++c.msgNo), [DYNAMIC_KEY]: '1' };
    const r = substitute(st.message, vuMap, ...o.maps);
    if (r.missing.length) { sendErrors++; bucket.err++; fail(`unresolved ${r.missing.map((v) => `{{${v}}}`).join(', ')}`); return; }
    try {
      c.ws.send(r.text);
    } catch (e) {
      sendErrors++; bucket.err++; fail(`send failed: ${(e as Error).message}`); return;
    }
    sent++; bucket.sent++;
    if (st.expectEcho) {
      c.pending.push({ text: r.text, at: t });
      if (c.pending.length > WS_LOAD_CAPS.maxPendingEchoes) { c.pending.shift(); echoTimeouts++; bucket.err++; fail('echo not received (too many waiting)'); }
    }
  };

  const open = (i: number) => {
    const t0 = performance.now();
    connecting.add(i);
    let ws: WebSocket;
    try {
      ws = connectFn(o.target);
    } catch (e) {
      connecting.delete(i);
      connectFailures++; bucket.err++; fail(`connect failed: ${(e as Error).message}`);
      return;
    }
    const c: Conn = { ws, open: false, closingByUs: false, msgNo: 0, pending: [] };
    conns[i] = c;
    ws.on('open', () => {
      connecting.delete(i);
      if (conns[i] !== c) { try { ws.close(1000); } catch { /* ignore */ } return; }
      c.open = true;
      opened++;
      connectLat.push(Math.round((performance.now() - t0) * 100) / 100);
      peak = Math.max(peak, openCount());
      if (st.message) {
        sendOne(i, c);
        c.timer = setInterval(() => sendOne(i, c), st.sendIntervalMs);
      }
    });
    ws.on('message', (data) => {
      received++; bucket.recv++;
      if (!st.expectEcho || !c.pending.length) return;
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data).toString('utf8');
      const k = c.pending.findIndex((x) => text === x.text || text.includes(x.text));
      if (k < 0) return;
      const ms = Math.round((performance.now() - c.pending[k].at) * 100) / 100;
      c.pending.splice(k, 1);
      echoMatched++;
      echoLat.push(ms);
      bucket.lat.push(ms);
    });
    ws.on('error', (e) => {
      if (!c.open && !c.closingByUs) { connectFailures++; bucket.err++; fail(`connect failed: ${e.message}`); c.closingByUs = true; }
    });
    ws.on('unexpected-response', (_req, res) => {
      connectFailures++; bucket.err++; fail(`handshake rejected: HTTP ${res.statusCode}`); c.closingByUs = true;
      try { ws.terminate(); } catch { /* ignore */ }
    });
    ws.on('close', (code, reason) => {
      connecting.delete(i);
      closing.delete(c);
      if (c.timer) clearInterval(c.timer);
      const key = `close ${code}`;
      if (c.open) closeCodes[key] = (closeCodes[key] ?? 0) + 1;
      if (c.open && !c.closingByUs) { disconnects++; fail(`disconnected: ${code}${reason.length ? ' ' + reason.toString('utf8') : ''}`); }
      c.open = false;
      if (conns[i] === c) conns[i] = undefined;
    });
  };

  const expireEchoes = () => {
    if (!st.expectEcho) return;
    const t = performance.now();
    for (const c of conns) {
      if (!c) continue;
      while (c.pending.length && t - c.pending[0].at > echoTimeout) { c.pending.shift(); echoTimeouts++; bucket.err++; fail(`echo not received within ${echoTimeout} ms`); }
    }
  };

  let lastTick = begin;
  const tick = () => {
    const t = performance.now();
    const dt = Math.max(0.001, (t - lastTick) / 1000);
    lastTick = t;
    const sorted = bucket.lat.sort((a, b) => a - b);
    const r1 = (v: number) => Math.round(v * 10) / 10;
    o.onSample?.({
      t: r1((t - begin) / 1000),
      vus: openCount(), targetVus: Math.min(vusAt(sched, elapsedS()), sched.maxVus),
      requests: sent, errors: errorsNow(), failedChecks: 0,
      rps: r1(bucket.sent / dt), p50: percentile(sorted, 50), p95: percentile(sorted, 95),
      avg: sorted.length ? r1(sorted.reduce((a, b) => a + b, 0) / sorted.length) : 0,
      min: sorted.length ? sorted[0] : 0, max: sorted.length ? sorted[sorted.length - 1] : 0,
      p90: percentile(sorted, 90), p99: percentile(sorted, 99),
      errorRate: bucket.sent + bucket.err ? Math.round((bucket.err / (bucket.sent + bucket.err)) * 1000) / 1000 : 0,
      failedCheckRate: 0,
      received, recvRate: r1(bucket.recv / dt), disconnects,
    });
    bucket = { sent: 0, recv: 0, err: 0, lat: [] };
  };

  // Control loop: every 50 ms, open / close connections toward the profile's target.
  await new Promise<void>((resolve) => {
    const sampleTimer = setInterval(tick, 1000);
    const control = setInterval(() => {
      if (!stopped && o.shouldStop?.()) { stopped = true; stoppedByUser = true; }
      if (!stopped && elapsedS() >= sched.totalSeconds) stopped = true;
      if (stopped) {
        clearInterval(control);
        clearInterval(sampleTimer);
        for (let i = 0; i < conns.length; i++) closeConn(i);
        resolve();
        return;
      }
      expireEchoes();
      const target = Math.min(vusAt(sched, elapsedS()), sched.maxVus);
      for (let i = target; i < conns.length; i++) if (conns[i]) closeConn(i);
      const now = performance.now();
      for (let i = 0; i < target; i++) {
        if (conns[i] || connecting.has(i)) continue;
        if (nextConnect > now) break;
        nextConnect = Math.max(nextConnect, now) + connectGap;
        open(i);
      }
    }, 50);
  });
  // Give clean closes a moment to finish (close frames out, close events in).
  const waitUntil = performance.now() + 2000;
  while (performance.now() < waitUntil && closing.size) await new Promise((r) => setTimeout(r, 25));
  for (const c of closing) try { c.ws.terminate(); } catch { /* ignore */ }
  tick();

  const elapsed = (performance.now() - begin) / 1000;
  const r3 = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
  const connectMs = summarizeLatency(connectLat);
  const echoMs = st.expectEcho ? summarizeLatency(echoLat) : undefined;
  const latencyMs = echoMs ?? connectMs;
  const errors = errorsNow();
  const attempts = sent + sendErrors + connectFailures;
  const status: Record<string, number> = { ...closeCodes };
  if (connectFailures) status['connect failed'] = connectFailures;
  const topErrors = [...reasons.entries()].map(([reason, count]) => ({ reason, count, kind: 'http' as const }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)).slice(0, 5);
  const latencySamples = echoMs ? echoMatched : connectLat.length;
  return {
    kind: 'websocket',
    vus: sched.maxVus,
    durationSeconds: r3(elapsed, 3),
    targetRps: p.rps,
    requests: sent,
    errors,
    errorRate: attempts ? r3(Math.min(1, errors / attempts), 4) : 0,
    failedChecks: 0,
    failedCheckRate: 0,
    rps: r3(sent / Math.max(elapsed, 0.001), 2),
    latencyMs,
    status,
    topErrors,
    skipped: rateSkipped,
    stoppedAtRequestCap: stoppedAtCap,
    stoppedByUser,
    profile: p.kind,
    maxVus: sched.maxVus,
    iterations: opened,
    perRequest: [],
    threshold: evaluateThreshold(latencyMs.p95, latencySamples, p.p95ThresholdMs),
    ws: {
      connectionsOpened: opened, connectFailures, peakConnections: peak,
      sent, received,
      sentPerSecond: r3(sent / Math.max(elapsed, 0.001), 2),
      receivedPerSecond: r3(received / Math.max(elapsed, 0.001), 2),
      errors, disconnects, connectMs, expectEcho: st.expectEcho, echoMatched, echoTimeouts,
      ...(echoMs ? { echoMs } : {}),
      sendIntervalMs: st.sendIntervalMs, rateSkipped,
    },
  };
}
