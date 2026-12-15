/**
 * Extension load test engine (no vscode import). Same model as the Go CLI's
 * `plainwire load` (cli/internal/load): VUs loop over the requests for a fixed
 * time, an optional total rate cap (token bucket, burst 1), a hard request cap,
 * nearest-rank latency percentiles, "error" = would fail in a collection run.
 * Caps and helpers come from ./caps, which is parity-tested against the CLI.
 *
 * Differences from the CLI (documented in docs/LOAD.md): requests go through
 * the extension's collection runner (Node fetch, not Go net/http); redirects
 * are not followed during a load test; per-second live samples are produced
 * for the chart.
 */
import { ApiRequest, isStreaming } from '../model/schema';
import { VarMap } from '../model/variables';
import { Sender } from '../http/send';
import { buildRequest } from '../http/build';
import { RunItem, runCollection, RunResult } from '../runner/runner';
import { Redactor } from '../security/redact';
import { TokenCache } from '../auth/oauth2';
import { FileReader } from '../http/files';
import { isLoopbackHost, LOAD_CAPS, LoadConfig, Latency, percentile, summarizeLatency, validateLoadConfig } from './caps';

export interface LoadSample {
  /** Seconds since start (end of this 1 s bucket). */
  t: number;
  vus: number;
  requests: number;
  errors: number;
  /** Requests completed in this bucket per second. */
  rps: number;
  p50: number;
  p95: number;
  errorRate: number;
}

export interface LoadReport {
  vus: number;
  durationSeconds: number;
  targetRps: number;
  requests: number;
  errors: number;
  errorRate: number;
  rps: number;
  latencyMs: Latency;
  status: Record<string, number>;
  topErrors: { reason: string; count: number }[];
  skipped: number;
  stoppedAtRequestCap: boolean;
  /** Stopped with the Stop button before the duration ended. */
  stoppedByUser: boolean;
}

/** Resolved origins of the runnable (HTTP) requests, or an error naming the request whose host does not resolve. */
export function targetOrigins(items: RunItem[], maps: VarMap[]): { origins: string[] } | { error: string } {
  const set = new Set<string>();
  for (const it of items) {
    if (!it.request || isStreaming(it.request)) continue;
    const b = buildRequest(it.request, maps);
    let u: URL;
    try {
      u = new URL(b.url);
    } catch {
      return { error: `${it.label}: the URL host must resolve before a load test (got "${b.url}")` };
    }
    if (!u.host || u.host.includes('{{')) return { error: `${it.label}: the URL host must resolve before a load test (got "${b.url}")` };
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: `${it.label}: only http and https URLs can be load-tested` };
    set.add(u.origin);
  }
  return { origins: [...set].sort() };
}

/** Origins that need an explicit confirmation (not loopback). */
export function needsConfirmation(origins: string[]): string[] {
  return origins.filter((o) => !isLoopbackHost(new URL(o).hostname));
}

export interface LoadOptions extends LoadConfig {
  maps: VarMap[];
  send: Sender;
  /** Origins the run is pinned to (from targetOrigins, after confirmation). */
  allowedOrigins: string[];
  timeoutMs?: number;
  redactor?: Redactor;
  readFile?: FileReader;
  /** Called about once per second with the last bucket. */
  onSample?: (s: LoadSample) => void;
  /** Stop early (the Stop button). In-flight requests finish. */
  shouldStop?: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const STOPPED = '\u0000plainwire-load-stopped';

/** Run a load test. Throws on invalid config. */
export async function runLoad(items: RunItem[], o: LoadOptions): Promise<LoadReport> {
  const bad = validateLoadConfig(o);
  if (bad) throw new Error(bad);
  const now = o.now ?? (() => performance.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const redactor = o.redactor ?? new Redactor();
  const tokenCache = new TokenCache();
  const allowed = new Set(o.allowedOrigins);
  // Redirects are not followed: load must not move to another host.
  const runItems: RunItem[] = items.map((it) => (it.request ? { ...it, request: { ...it.request, settings: { ...(it.request.settings ?? {}), followRedirects: false } } as ApiRequest } : it));

  const begin = now();
  const endAt = begin + o.durationSeconds * 1000;
  let stopped = false;
  let stoppedByUser = false;
  const isOver = () => {
    if (stopped) return true;
    if (o.shouldStop?.()) { stopped = stoppedByUser = true; return true; }
    if (now() >= endAt) { stopped = true; return true; }
    return false;
  };
  let started = 0;
  let nextSlot = begin;
  const interval = o.rps > 0 ? 1000 / o.rps : 0;
  let stoppedAtCap = false;

  // Admit one request: rate cap (burst 1), request cap, time and host pin.
  const pace = async (req: ApiRequest, maps: VarMap[]): Promise<string | undefined> => {
    if (isOver()) return STOPPED;
    if (interval) {
      const t = now();
      const slot = Math.max(nextSlot, t);
      nextSlot = slot + interval;
      if (slot > t) await sleep(slot - t);
      if (isOver()) return STOPPED;
    }
    if (++started > LOAD_CAPS.maxRequests) { stopped = true; stoppedAtCap = true; return STOPPED; }
    let origin = '';
    try { origin = new URL(buildRequest(req, maps).url).origin; } catch { /* reported by the send */ }
    if (origin && !allowed.has(origin)) return `${origin} is not one of the confirmed load-test hosts; not sent`;
    return undefined;
  };

  const samples: number[] = [];
  const status: Record<string, number> = {};
  const reasons = new Map<string, number>();
  let nReq = 0;
  let nErr = 0;
  let skipped = 0;
  let activeVus = 0;
  let bucket: { lat: number[]; req: number; err: number } = { lat: [], req: 0, err: 0 };
  const record = (r: RunResult) => {
    if (r.message === STOPPED) return;
    if (r.skipped) { skipped++; return; }
    samples.push(r.timeMs);
    nReq++;
    bucket.req++;
    bucket.lat.push(r.timeMs);
    const key = r.status ? String(r.status) : 'error';
    status[key] = (status[key] ?? 0) + 1;
    if (!r.passed) {
      nErr++;
      bucket.err++;
      const reason = r.message || (r.status ? `status ${r.status}, expected ${r.expected}` : 'failed');
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
  };

  let lastTick = begin;
  const tick = () => {
    const t = now();
    const dt = Math.max(0.001, (t - lastTick) / 1000);
    lastTick = t;
    const sorted = bucket.lat.sort((a, b) => a - b);
    o.onSample?.({
      t: Math.round(((t - begin) / 1000) * 10) / 10,
      vus: activeVus,
      requests: nReq,
      errors: nErr,
      rps: Math.round((bucket.req / dt) * 10) / 10,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      errorRate: bucket.req ? Math.round((bucket.err / bucket.req) * 1000) / 1000 : 0,
    });
    bucket = { lat: [], req: 0, err: 0 };
  };
  const timer = setInterval(tick, 1000);

  const vu = async () => {
    activeVus++;
    try {
      while (!isOver()) {
        let reached = 0;
        await runCollection(runItems, o.maps, o.send, {
          timeoutMs: o.timeoutMs,
          tokenCache,
          redactor,
          readFile: o.readFile,
          captured: {}, // fresh per loop
          isCancelled: isOver,
          beforeSend: async (req, maps) => {
            const why = await pace(req, maps);
            if (why === undefined) reached++;
            return why;
          },
          onResult: (r) => record(r),
        });
        if (!reached) break; // nothing reached the network: do not spin
      }
    } finally {
      activeVus--;
    }
  };
  try {
    await Promise.all(Array.from({ length: o.vus }, () => vu()));
  } finally {
    clearInterval(timer);
  }
  tick();
  const elapsed = (now() - begin) / 1000;
  const r3 = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
  const topErrors = [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)).slice(0, 5);
  return {
    vus: o.vus,
    durationSeconds: r3(elapsed, 3),
    targetRps: o.rps,
    requests: nReq,
    errors: nErr,
    errorRate: nReq ? r3(nErr / nReq, 4) : 0,
    rps: nReq ? r3(nReq / Math.max(elapsed, 0.001), 2) : 0,
    latencyMs: summarizeLatency(samples),
    status,
    topErrors,
    skipped,
    stoppedAtRequestCap: stoppedAtCap,
    stoppedByUser,
  };
}
