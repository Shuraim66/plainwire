import { describe, expect, it } from 'vitest';
import { downsample, historyDetail, historyEntry, historySummaries, LOAD_DETAIL_MAX_SAMPLES, LOAD_HISTORY_DETAIL_MAX, pushHistory, validHistory } from '../src/load/history';
import type { LoadReport, LoadSample } from '../src/load/engine';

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
  it('a run keeps its detail (report + samples) so its row can be reopened', () => {
    const samples = Array.from({ length: 600 }, (_, i) => ({ t: i + 1, requests: (i + 1) * 10, errors: 0, failedChecks: i }) as unknown as LoadSample);
    const full = { ...report, status: { 200: 100, 500: 20 }, perRequest: Array.from({ length: 150 }, (_, i) => ({ name: 'r' + i })), topErrors: [{ reason: 'x', count: 1, kind: 'check' }] } as unknown as LoadReport;
    const e = historyEntry(full, 'orders', null, [], new Date(), samples);
    expect(e.detail!.report.status).toEqual({ 200: 100, 500: 20 });
    expect(e.detail!.report.topErrors).toEqual([{ reason: 'x', count: 1, kind: 'check' }]);
    expect(e.detail!.report.perRequest.length).toBe(100);
    expect(e.detail!.samples.length).toBe(LOAD_DETAIL_MAX_SAMPLES);
    expect(e.detail!.samples[0].t).toBe(1);
    expect(e.detail!.samples.at(-1)!.t).toBe(600); // the last (cumulative) point is kept
    expect(JSON.stringify(e).length).toBeLessThan(200_000);
    expect(historyEntry(report, 'o', null, []).detail).toBeUndefined();
  });
  it('downsample keeps short series whole and thins long ones evenly', () => {
    expect(downsample([1, 2, 3], 5)).toEqual([1, 2, 3]);
    expect(downsample([0, 1, 2, 3, 4, 5, 6, 7, 8], 3)).toEqual([0, 4, 8]);
    expect(historyDetail(report, []).samples).toEqual([]);
  });
  it('only the newest runs keep detail; older rows become summary-only; summaries flag it', () => {
    let list: unknown = [];
    for (let i = 0; i < LOAD_HISTORY_DETAIL_MAX + 5; i++) list = pushHistory(list, historyEntry(report, 't' + i, null, [], new Date(), [{ t: 1 } as LoadSample]));
    const v = validHistory(list);
    expect(v.length).toBe(LOAD_HISTORY_DETAIL_MAX + 5);
    expect(v.filter((e) => e.detail).length).toBe(LOAD_HISTORY_DETAIL_MAX);
    expect(v[0].detail).toBeDefined();
    expect(v.at(-1)!.detail).toBeUndefined();
    const sums = historySummaries(v);
    expect(sums[0]).toMatchObject({ hasDetail: true, title: v[0].title });
    expect('detail' in sums[0]).toBe(false);
    expect(sums.at(-1)!.hasDetail).toBe(false);
  });
  it('old summary-only rows and malformed detail stay listed without detail', () => {
    const old = { id: 'o', at: '2026-12-01T00:00:00Z', title: 'old', latencyMs: { mean: 1 }, errorRate: 0.5 };
    const bad = { ...old, id: 'b', detail: { report: 'nope', samples: 3 } };
    const v = validHistory([old, bad]);
    expect(v.map((e) => [e.id, e.detail])).toEqual([['o', undefined], ['b', undefined]]);
  });
});

describe('load history: WebSocket runs', () => {
  it('a WebSocket report saves kind and connection counts; HTTP reports do not', async () => {
    const { historyEntry: he, validHistory: vh, pushHistory: ph } = await import('../src/load/history');
    const lat = { min: 1, mean: 2, p50: 2, p90: 3, p95: 4, p99: 5, max: 6 };
    const base = { vus: 2, durationSeconds: 1, targetRps: 0, requests: 10, errors: 0, errorRate: 0, failedChecks: 0, failedCheckRate: 0, rps: 10, latencyMs: lat, status: {}, topErrors: [], skipped: 0, stoppedAtRequestCap: false, stoppedByUser: false, profile: 'fixed' as const, maxVus: 2, iterations: 2, perRequest: [] };
    const ws = { ...base, kind: 'websocket', ws: { connectionsOpened: 2, received: 9, disconnects: 1, expectEcho: true } };
    const e = he(ws as never, 'bets', null, ['ws://127.0.0.1:1'], new Date(), []);
    expect(e.kind).toBe('websocket');
    expect(e.ws).toEqual({ connections: 2, received: 9, disconnects: 1, expectEcho: true });
    expect(vh(ph([], e))[0].ws?.received).toBe(9);
    const h = he(base, 'x', null, []);
    expect(h.kind).toBeUndefined();
    expect(h.ws).toBeUndefined();
  });
});
