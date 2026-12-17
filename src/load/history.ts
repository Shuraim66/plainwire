/** Saved load-test results (per workspace, newest first) for the panel's History list and Compare view. Pure. */
import type { LoadReport, LoadSample } from './engine';

/** Full result of a run, kept so a History row can reopen it (chart, cards, per-request, status, top errors). */
export interface LoadHistoryDetail {
  report: LoadReport;
  samples: LoadSample[];
}

export interface LoadHistoryEntry {
  id: string;
  at: string;
  title: string;
  env: string | null;
  origins: string[];
  profile: string;
  maxVus: number;
  durationSeconds: number;
  requests: number;
  rps: number;
  /** HTTP / network error rate (runs saved before the split: every failure). */
  errorRate: number;
  /** Failed-check rate (good status, failing assertion / script); absent on runs saved before the split. */
  failedCheckRate?: number;
  latencyMs: { mean: number; p90: number; p95: number; p99: number; max: number };
  thresholdPass?: boolean;
  stoppedByUser: boolean;
  /** WebSocket load runs: requests = messages sent, rps = messages sent per second, latency = echo (or connect) latency. */
  kind?: 'websocket';
  ws?: { connections: number; received: number; disconnects: number; expectEcho: boolean };
  /** Only on the newest LOAD_HISTORY_DETAIL_MAX runs; older runs (and runs saved by older versions) are summary-only. */
  detail?: LoadHistoryDetail;
}

export const LOAD_HISTORY_MAX = 50;
/** Runs that keep their full detail; older ones keep the summary row only. */
export const LOAD_HISTORY_DETAIL_MAX = 20;
/** Chart points kept per run (a 10-minute run has 600 one-second samples). */
export const LOAD_DETAIL_MAX_SAMPLES = 300;
/** Per-request rows kept per run. */
export const LOAD_DETAIL_MAX_REQUESTS = 100;
/** Distinct status codes kept per run. */
export const LOAD_DETAIL_MAX_STATUS = 50;

/**
 * Evenly thin the samples to at most max points, always keeping the first and last.
 * Cumulative counters stay exact; per-second rates of dropped seconds are not merged.
 */
export function downsample<T>(samples: T[], max = LOAD_DETAIL_MAX_SAMPLES): T[] {
  if (samples.length <= max) return [...samples];
  if (max < 2) return samples.slice(-1);
  const out: T[] = [];
  const step = (samples.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(samples[Math.round(i * step)]);
  return out;
}

/** The stored detail of a run: capped so 20 runs stay well under a few MB of workspace storage. */
export function historyDetail(r: LoadReport, samples: LoadSample[]): LoadHistoryDetail {
  const status = Object.fromEntries(Object.entries(r.status ?? {}).sort((a, b) => b[1] - a[1]).slice(0, LOAD_DETAIL_MAX_STATUS));
  return {
    report: { ...r, status, perRequest: (r.perRequest ?? []).slice(0, LOAD_DETAIL_MAX_REQUESTS), topErrors: (r.topErrors ?? []).slice(0, 5) },
    samples: downsample(samples),
  };
}

export function historyEntry(r: LoadReport, title: string, env: string | null, origins: string[], at = new Date(), samples?: LoadSample[]): LoadHistoryEntry {
  const l = r.latencyMs;
  return {
    id: `${at.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    at: at.toISOString(), title, env, origins: [...origins],
    profile: r.profile, maxVus: r.maxVus || r.vus, durationSeconds: r.durationSeconds,
    requests: r.requests, rps: r.rps, errorRate: r.errorRate, failedCheckRate: r.failedCheckRate,
    latencyMs: { mean: l.mean, p90: l.p90, p95: l.p95, p99: l.p99, max: l.max },
    thresholdPass: r.threshold ? r.threshold.pass : undefined,
    stoppedByUser: r.stoppedByUser,
    ...(wsOf(r) ? { kind: 'websocket' as const, ws: wsOf(r) } : {}),
    ...(samples ? { detail: historyDetail(r, samples) } : {}),
  };
}

function wsOf(r: LoadReport): LoadHistoryEntry['ws'] {
  const x = r as LoadReport & { kind?: string; ws?: { connectionsOpened: number; received: number; disconnects: number; expectEcho: boolean } };
  if (x.kind !== 'websocket' || !x.ws) return undefined;
  return { connections: x.ws.connectionsOpened, received: x.ws.received, disconnects: x.ws.disconnects, expectEcho: x.ws.expectEcho };
}

/** Newest first, capped. Drops malformed stored entries; only the newest detailMax keep their detail. */
export function pushHistory(list: unknown, e: LoadHistoryEntry, max = LOAD_HISTORY_MAX, detailMax = LOAD_HISTORY_DETAIL_MAX): LoadHistoryEntry[] {
  return [e, ...validHistory(list)].slice(0, max).map((x, i) => (i < detailMax || !x.detail ? x : summaryOnly(x)));
}

function summaryOnly(e: LoadHistoryEntry): LoadHistoryEntry {
  const { detail: _drop, ...rest } = e;
  void _drop;
  return rest;
}

/** Summary rows for the list (the panel asks for a run's detail when its row is opened). */
export function historySummaries(list: LoadHistoryEntry[]): (Omit<LoadHistoryEntry, 'detail'> & { hasDetail: boolean })[] {
  return list.map((e) => ({ ...summaryOnly(e), hasDetail: !!e.detail }));
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

function validDetail(d: unknown): d is LoadHistoryDetail {
  return isObj(d) && isObj(d.report) && isObj(d.report.latencyMs) && Array.isArray(d.samples) && d.samples.every(isObj);
}

export function validHistory(list: unknown): LoadHistoryEntry[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((x): x is LoadHistoryEntry => isObj(x) && typeof x.id === 'string' && typeof x.at === 'string' && isObj(x.latencyMs))
    .map((x) => (x.detail === undefined || validDetail(x.detail) ? x : summaryOnly(x)));
}
