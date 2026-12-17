/**
 * Extension load test engine (no vscode import). Same model as the Go CLI's
 * `plainwire load` (cli/internal/load): VUs loop over the requests for a fixed
 * time, an optional total rate cap (token bucket, burst 1), a hard request cap,
 * nearest-rank latency percentiles. A request that would fail in a collection run
 * is either an "error" (HTTP / network: not sent or an unexpected status) or a
 * "failed check" (good status, failing assertion / capture / script test).
 * Caps and helpers come from ./caps, which is parity-tested against the CLI.
 *
 * Differences from the CLI (documented in docs/LOAD.md): requests go through
 * the extension's collection runner (Node fetch, not Go net/http); redirects
 * are not followed during a load test; per-second live samples are produced
 * for the chart.
 */
import { ApiRequest, isStreaming } from '../model/schema';
import { DYNAMIC_KEY, VarMap } from '../model/variables';
import { Sender } from '../http/send';
import { buildRequest } from '../http/build';
import { RunItem, runCollection, RunResult } from '../runner/runner';
import { Redactor } from '../security/redact';
import { TokenCache } from '../auth/oauth2';
import { FileReader } from '../http/files';
import { isLoopbackHost, LOAD_CAPS, LoadConfig, Latency, percentile, summarizeLatency } from './caps';
import { evaluateThreshold, LoadProfile, ProfileKind, schedule, ThresholdResult, validateProfile, vusAt } from './profile';

export interface LoadSample {
  /** Seconds since start (end of this 1 s bucket). */
  t: number;
  vus: number;
  requests: number;
  /** Cumulative HTTP / network errors (not sent, or an unexpected status). */
  errors: number;
  /** Cumulative failed checks: good status, but an assertion or script test failed. */
  failedChecks: number;
  /** Requests completed in this bucket per second. */
  rps: number;
  p50: number;
  p95: number;
  /** Latency of requests completed in this bucket (ms). */
  avg: number;
  min: number;
  max: number;
  p90: number;
  p99: number;
  /** HTTP / network error share of this bucket (0..1). */
  errorRate: number;
  /** Failed-check share of this bucket (0..1). */
  failedCheckRate: number;
  /** Target VUs of the profile at this time. */
  targetVus: number;
}

export interface RequestStats {
  name: string;
  requests: number;
  errors: number;
  errorRate: number;
  failedChecks: number;
  failedCheckRate: number;
  rps: number;
  latencyMs: Latency;
}

export interface LoadReport {
  vus: number;
  durationSeconds: number;
  targetRps: number;
  requests: number;
  /** HTTP / network errors: not sent, or a status other than expected (expect.status, else 2xx). */
  errors: number;
  errorRate: number;
  /** The status was as expected, but an assertion, capture or script test failed. */
  failedChecks: number;
  failedCheckRate: number;
  rps: number;
  latencyMs: Latency;
  status: Record<string, number>;
  /** Most frequent failure reasons; kind "http" is an HTTP / network error, "check" a failed check. */
  topErrors: { reason: string; count: number; kind?: 'http' | 'check' }[];
  skipped: number;
  stoppedAtRequestCap: boolean;
  /** Stopped with the Stop button before the duration ended. */
  stoppedByUser: boolean;
  profile: ProfileKind;
  /** Highest VU count of the profile. */
  maxVus: number;
  /** Completed iterations (collection loops) across all VUs. */
  iterations: number;
  perRequest: RequestStats[];
  threshold?: ThresholdResult;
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

export interface LoadOptions extends LoadConfig, Partial<Omit<LoadProfile, 'vus' | 'durationSeconds' | 'rps'>> {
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
  /** Re-check interval of a VU parked above the current target. */
  parkMs?: number;
}

const STOPPED = '\u0000plainwire-load-stopped';

/** Run a load test. Throws on invalid config. */
export async function runLoad(items: RunItem[], o: LoadOptions): Promise<LoadReport> {
  const profile: LoadProfile = {
    kind: o.kind ?? 'fixed', vus: o.vus, durationSeconds: o.durationSeconds, rps: o.rps,
    rampUpSeconds: o.rampUpSeconds, rampDownSeconds: o.rampDownSeconds, baseVus: o.baseVus,
    iterations: o.iterations, thinkTimeMs: o.thinkTimeMs, p95ThresholdMs: o.p95ThresholdMs,
  };
  const bad = validateProfile(profile);
  if (bad) throw new Error(bad);
  const sched = schedule(profile);
  const now = o.now ?? (() => performance.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const redactor = o.redactor ?? new Redactor();
  const tokenCache = new TokenCache();
  const allowed = new Set(o.allowedOrigins);
  // Redirects are not followed: load must not move to another host.
  const runItems: RunItem[] = items.map((it) => (it.request ? { ...it, request: { ...it.request, settings: { ...(it.request.settings ?? {}), followRedirects: false } } as ApiRequest } : it));

  const begin = now();
  const endAt = begin + sched.totalSeconds * 1000;
  const elapsedS = () => (now() - begin) / 1000;
  const targetNow = () => vusAt(sched, elapsedS());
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
  const reasons = new Map<string, { count: number; kind: 'http' | 'check' }>();
  let nReq = 0;
  let nErr = 0;
  let nChk = 0;
  let skipped = 0;
  let activeVus = 0;
  let bucket = { lat: [] as number[], req: 0, err: 0, chk: 0 };
  const perReq = new Map<string, { lat: number[]; errors: number; checks: number }>();
  for (const it of items) if (it.request && !isStreaming(it.request) && !perReq.has(it.label)) perReq.set(it.label, { lat: [], errors: 0, checks: 0 });
  let iterationsDone = 0;
  const record = (r: RunResult) => {
    if (r.message === STOPPED) return;
    if (r.skipped) { skipped++; return; }
    const pr = perReq.get(r.label) ?? perReq.set(r.label, { lat: [], errors: 0, checks: 0 }).get(r.label)!;
    pr.lat.push(r.timeMs);
    samples.push(r.timeMs);
    nReq++;
    bucket.req++;
    bucket.lat.push(r.timeMs);
    const key = r.status ? String(r.status) : 'error';
    status[key] = (status[key] ?? 0) + 1;
    if (!r.passed) {
      // A good status with a failing assertion / script is a failed check, not an HTTP error.
      const kind = r.statusPassed ? 'check' : 'http';
      if (kind === 'check') { nChk++; bucket.chk++; pr.checks++; } else { nErr++; bucket.err++; pr.errors++; }
      const reason = r.message || (r.status ? `status ${r.status}, expected ${r.expected}` : 'failed');
      const cur = reasons.get(reason);
      if (cur) cur.count++; else reasons.set(reason, { count: 1, kind });
    }
  };

  let lastTick = begin;
  const tick = () => {
    const t = now();
    const dt = Math.max(0.001, (t - lastTick) / 1000);
    lastTick = t;
    const sorted = bucket.lat.sort((a, b) => a - b);
    const r1 = (v: number) => Math.round(v * 10) / 10;
    o.onSample?.({
      t: Math.round(((t - begin) / 1000) * 10) / 10,
      vus: activeVus,
      requests: nReq,
      errors: nErr,
      failedChecks: nChk,
      rps: Math.round((bucket.req / dt) * 10) / 10,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      avg: sorted.length ? r1(sorted.reduce((a, b) => a + b, 0) / sorted.length) : 0,
      min: sorted.length ? sorted[0] : 0,
      max: sorted.length ? sorted[sorted.length - 1] : 0,
      p90: percentile(sorted, 90),
      p99: percentile(sorted, 99),
      errorRate: bucket.req ? Math.round((bucket.err / bucket.req) * 1000) / 1000 : 0,
      failedCheckRate: bucket.req ? Math.round((bucket.chk / bucket.req) * 1000) / 1000 : 0,
      targetVus: Math.min(targetNow(), sched.maxVus),
    });
    bucket = { lat: [], req: 0, err: 0, chk: 0 };
  };
  const timer = setInterval(tick, 1000);

  const parkMs = o.parkMs ?? 100;
  const think = o.thinkTimeMs ?? 0;
  let iterationsClaimed = 0;
  const claim = () => (profile.iterations === undefined ? true : iterationsClaimed < profile.iterations ? (iterationsClaimed++, true) : false);
  // Sleep in small steps so Stop and the end of the run are noticed quickly.
  const pause = async (ms: number) => {
    const until = now() + ms;
    while (!isOver() && now() < until) await sleep(Math.min(parkMs, until - now()));
  };

  const vu = async (index: number) => {
    let active = false;
    let iteration = 0;
    try {
      while (!isOver()) {
        // Above the profile's current target: wait (ramp-up not reached yet, or ramping down).
        if (index >= targetNow()) {
          if (active) { activeVus--; active = false; }
          await pause(parkMs);
          continue;
        }
        if (!claim()) break;
        if (!active) { activeVus++; active = true; }
        let reached = 0;
        // {{$vu}} (1-based VU number) and {{$iteration}} (1-based, per VU); dynamic built-ins always on in a load run.
        const vuMap: VarMap = { $vu: String(index + 1), $iteration: String(++iteration), [DYNAMIC_KEY]: '1' };
        await runCollection(runItems, [vuMap, ...o.maps], o.send, {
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
        iterationsDone++;
        if (think > 0) await pause(think);
      }
    } finally {
      if (active) activeVus--;
    }
  };
  try {
    await Promise.all(Array.from({ length: sched.maxVus }, (_, i) => vu(i)));
  } finally {
    clearInterval(timer);
  }
  tick();
  const elapsed = (now() - begin) / 1000;
  const r3 = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
  const topErrors = [...reasons.entries()].map(([reason, v]) => ({ reason, count: v.count, kind: v.kind })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)).slice(0, 5);
  const perRequest: RequestStats[] = [...perReq.entries()].filter(([, v]) => v.lat.length).map(([name, v]) => ({
    name, requests: v.lat.length, errors: v.errors, errorRate: r3(v.errors / v.lat.length, 4),
    failedChecks: v.checks, failedCheckRate: r3(v.checks / v.lat.length, 4),
    rps: r3(v.lat.length / Math.max(elapsed, 0.001), 2), latencyMs: summarizeLatency(v.lat),
  }));
  const latencyMs = summarizeLatency(samples);
  return {
    vus: sched.maxVus,
    durationSeconds: r3(elapsed, 3),
    targetRps: o.rps,
    requests: nReq,
    errors: nErr,
    errorRate: nReq ? r3(nErr / nReq, 4) : 0,
    failedChecks: nChk,
    failedCheckRate: nReq ? r3(nChk / nReq, 4) : 0,
    rps: nReq ? r3(nReq / Math.max(elapsed, 0.001), 2) : 0,
    latencyMs,
    status,
    topErrors,
    skipped,
    stoppedAtRequestCap: stoppedAtCap,
    stoppedByUser,
    profile: profile.kind,
    maxVus: sched.maxVus,
    iterations: iterationsDone,
    perRequest,
    threshold: evaluateThreshold(latencyMs.p95, nReq, profile.p95ThresholdMs),
  };
}
