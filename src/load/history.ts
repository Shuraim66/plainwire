/** Saved load-test results (per workspace, newest first) for the panel's History list and Compare view. Pure. */
import type { LoadReport } from './engine';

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
}

export const LOAD_HISTORY_MAX = 50;

export function historyEntry(r: LoadReport, title: string, env: string | null, origins: string[], at = new Date()): LoadHistoryEntry {
  const l = r.latencyMs;
  return {
    id: `${at.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    at: at.toISOString(), title, env, origins: [...origins],
    profile: r.profile, maxVus: r.maxVus || r.vus, durationSeconds: r.durationSeconds,
    requests: r.requests, rps: r.rps, errorRate: r.errorRate, failedCheckRate: r.failedCheckRate,
    latencyMs: { mean: l.mean, p90: l.p90, p95: l.p95, p99: l.p99, max: l.max },
    thresholdPass: r.threshold ? r.threshold.pass : undefined,
    stoppedByUser: r.stoppedByUser,
  };
}

/** Newest first, capped. Drops malformed stored entries. */
export function pushHistory(list: unknown, e: LoadHistoryEntry, max = LOAD_HISTORY_MAX): LoadHistoryEntry[] {
  return [e, ...validHistory(list)].slice(0, max);
}

export function validHistory(list: unknown): LoadHistoryEntry[] {
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is LoadHistoryEntry => !!x && typeof x === 'object' && typeof (x as LoadHistoryEntry).id === 'string' && typeof (x as LoadHistoryEntry).at === 'string' && typeof (x as LoadHistoryEntry).latencyMs === 'object');
}
