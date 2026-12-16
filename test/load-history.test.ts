import { describe, expect, it } from 'vitest';
import { historyEntry, pushHistory, validHistory } from '../src/load/history';
import type { LoadReport } from '../src/load/engine';

const report = { vus: 3, maxVus: 5, durationSeconds: 10, targetRps: 0, requests: 120, errors: 1, errorRate: 0.01, rps: 12, latencyMs: { mean: 4, min: 1, max: 9, p50: 3, p90: 7, p95: 8, p99: 9 }, status: {}, topErrors: [], skipped: 0, stoppedAtRequestCap: false, stoppedByUser: false, profile: 'ramp', iterations: 40, perRequest: [], threshold: { p95ThresholdMs: 10, p95Ms: 8, pass: true } } as unknown as LoadReport;

describe('load history', () => {
  it('entry keeps the comparable numbers only', () => {
    const e = historyEntry(report, 'orders', 'dev', ['http://127.0.0.1:1'], new Date('2026-12-17T00:00:00Z'));
    expect(e).toMatchObject({ at: '2026-12-17T00:00:00.000Z', title: 'orders', env: 'dev', profile: 'ramp', maxVus: 5, requests: 120, rps: 12, errorRate: 0.01, thresholdPass: true, latencyMs: { mean: 4, p90: 7, p95: 8, p99: 9, max: 9 } });
  });
  it('newest first, capped, malformed stored entries dropped', () => {
    const mk = (i: number) => historyEntry(report, 't' + i, null, []);
    let list: unknown = [{ bogus: 1 }, 'x'];
    for (let i = 0; i < 5; i++) list = pushHistory(list, mk(i), 3);
    const v = validHistory(list);
    expect(v.map((e) => e.title)).toEqual(['t4', 't3', 't2']);
    expect(validHistory('nope')).toEqual([]);
  });
});
