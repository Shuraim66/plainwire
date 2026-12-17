import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isLoopbackHost, LOAD_CAPS, percentile, validateLoadConfig } from '../src/load/caps';
import { needsConfirmation, runLoad, targetOrigins, LoadSample } from '../src/load/engine';
import { newRequest } from '../src/model/schema';
import { sendRequest } from '../src/http/send';
import { RunItem } from '../src/runner/runner';

interface Golden {
  caps: Record<string, number>;
  validate: { vus: number; durationSeconds: number; rps: number; error: string | null }[];
  loopback: [string, boolean][];
  percentile: { sorted: number[]; p: number; want: number }[];
}
const g = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'parity', 'load.json'), 'utf8')) as Golden;

describe('load caps and helpers (parity with the Go CLI: load.json)', () => {
  it('caps', () => expect({ ...LOAD_CAPS }).toEqual(g.caps));
  it.each(g.validate)('validate %j', (c) => {
    expect(validateLoadConfig(c) ?? null).toBe(c.error);
  });
  it.each(g.loopback)('loopback %s = %s', (h, want) => expect(isLoopbackHost(h)).toBe(want));
  it.each(g.percentile)('percentile %j', (c) => expect(percentile(c.sorted, c.p)).toBe(c.want));
});

let base = '';
let hits = 0;
const srv = http.createServer((req, res) => {
  hits++;
  if (req.url === '/fail') { res.writeHead(500); res.end('no'); return; }
  if (req.url === '/slow') { setTimeout(() => { res.writeHead(200); res.end('slow'); }, 25); return; }
  if (req.url === '/redirect') { res.writeHead(302, { location: 'http://example.invalid/x' }); res.end(); return; }
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('ok');
});
beforeAll(async () => {
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(() => srv.close());
const item = (p: string): RunItem => ({ file: p, label: p, request: newRequest(p, 'GET', `{{base}}${p}`) });

describe('load engine', () => {
  it('target origins resolve; loopback needs no confirmation; unresolved host refused', () => {
    expect(targetOrigins([item('/a'), item('/b')], [{ base }])).toEqual({ origins: [base] });
    expect(needsConfirmation([base, 'https://api.example.com'])).toEqual(['https://api.example.com']);
    expect(targetOrigins([item('/a')], [])).toMatchObject({ error: expect.stringMatching(/host must resolve/) });
  });
  it('runs VUs for the duration under the rate cap, with live samples and a summary', async () => {
    hits = 0;
    const samples: LoadSample[] = [];
    const rep = await runLoad([item('/ok'), item('/fail')], { vus: 3, durationSeconds: 2, rps: 20, maps: [{ base }], send: sendRequest, allowedOrigins: [base], onSample: (s) => samples.push(s) });
    // 20 req/s for 2 s, burst 1: about 40 (a little slack for timing)
    expect(rep.requests).toBeGreaterThanOrEqual(30);
    expect(rep.requests).toBeLessThanOrEqual(44);
    expect(rep.errors).toBeGreaterThan(0);
    expect(rep.status['500']).toBe(rep.errors);
    expect(rep.status['200'] + rep.status['500']).toBe(rep.requests);
    expect(rep.errorRate).toBeCloseTo(rep.errors / rep.requests, 3);
    expect(rep.latencyMs.p99).toBeGreaterThanOrEqual(rep.latencyMs.p50);
    expect(rep.topErrors[0].reason).toMatch(/500/);
    expect(samples.length).toBeGreaterThanOrEqual(2);
    expect(samples[0].vus).toBe(3);
    expect(hits).toBe(rep.requests);
  });
  it('Stop ends early and is reported', async () => {
    let stop = false;
    setTimeout(() => { stop = true; }, 300);
    const rep = await runLoad([item('/ok')], { vus: 2, durationSeconds: 10, rps: 50, maps: [{ base }], send: sendRequest, allowedOrigins: [base], shouldStop: () => stop });
    expect(rep.stoppedByUser).toBe(true);
    expect(rep.durationSeconds).toBeLessThan(2);
  });
  it('is pinned: a host outside the confirmed origins is not sent; redirects are not followed', async () => {
    hits = 0;
    const rep = await runLoad([item('/redirect')], { vus: 1, durationSeconds: 1, rps: 5, maps: [{ base }], send: sendRequest, allowedOrigins: [base] });
    expect(rep.status['302']).toBe(rep.requests);
    const blocked = await runLoad([item('/ok')], { vus: 1, durationSeconds: 1, rps: 5, maps: [{ base }], send: sendRequest, allowedOrigins: ['http://127.0.0.1:1'] });
    expect(blocked.topErrors[0].reason).toMatch(/not one of the confirmed load-test hosts/);
  });
  it('refuses configs over the caps', async () => {
    await expect(runLoad([item('/ok')], { vus: 1001, durationSeconds: 1, rps: 0, maps: [{ base }], send: sendRequest, allowedOrigins: [base] })).rejects.toThrow(/--vus must be 1 to 1000/);
  });
});

describe('load engine: profiles, iterations, think time, per-request stats, p95 gate', () => {
  it('ramp profile: VUs follow the schedule (0 -> 4 over 2 s, hold 1 s)', async () => {
    const samples: LoadSample[] = [];
    const rep = await runLoad([item('/ok')], { maps: [{ base }], send: sendRequest, allowedOrigins: [base], kind: 'ramp', vus: 4, durationSeconds: 1, rampUpSeconds: 2, rampDownSeconds: 0, rps: 40, onSample: (s) => samples.push(s) });
    expect(rep.profile).toBe('ramp');
    expect(rep.maxVus).toBe(4);
    expect(samples[0].targetVus).toBe(2); // t=1 s of a 2 s ramp to 4
    expect(samples[0].vus).toBeLessThanOrEqual(2);
    expect(Math.max(...samples.map((s) => s.vus))).toBe(4);
    expect(rep.durationSeconds).toBeGreaterThanOrEqual(2.9);
  });
  it('iterations mode runs exactly N iterations, then ends before the time limit', async () => {
    hits = 0;
    const rep = await runLoad([item('/ok'), item('/ok2')], { maps: [{ base }], send: sendRequest, allowedOrigins: [base], vus: 3, durationSeconds: 30, rps: 0, iterations: 7 });
    expect(rep.iterations).toBe(7);
    expect(rep.requests).toBe(14);
    expect(hits).toBe(14);
    expect(rep.durationSeconds).toBeLessThan(5);
  });
  it('think time between iterations slows a VU down', async () => {
    const rep = await runLoad([item('/ok')], { maps: [{ base }], send: sendRequest, allowedOrigins: [base], vus: 1, durationSeconds: 1, rps: 0, thinkTimeMs: 300 });
    expect(rep.requests).toBeGreaterThanOrEqual(3);
    expect(rep.requests).toBeLessThanOrEqual(5);
  });
  it('a 200 with a failing script test or assertion is a failed check, not an HTTP error', async () => {
    const script: RunItem = { ...item('/ok'), label: 'script' };
    script.request = { ...script.request!, scripts: { post: "pw.test('always fails', () => { throw new Error('nope'); });" } };
    const assertion: RunItem = { ...item('/ok'), label: 'assertion' };
    assertion.request = { ...assertion.request!, expect: { status: 200, assertions: [{ source: 'body', op: 'contains', value: 'missing-text' }] } };
    const samples: LoadSample[] = [];
    const rep = await runLoad([script, assertion, item('/fail')], { maps: [{ base }], send: sendRequest, allowedOrigins: [base], vus: 1, durationSeconds: 30, rps: 0, iterations: 4, onSample: (x) => samples.push(x) });
    expect(rep.requests).toBe(12);
    expect([rep.errors, rep.failedChecks, rep.errorRate, rep.failedCheckRate]).toEqual([4, 8, 0.3333, 0.6667]);
    expect(rep.perRequest.map((r) => [r.name, r.errorRate, r.failedCheckRate])).toEqual([['script', 0, 1], ['assertion', 0, 1], ['/fail', 1, 0]]);
    expect(rep.topErrors.find((e) => e.reason.includes('always fails'))?.kind).toBe('check');
    expect(rep.topErrors.find((e) => e.kind === 'http')?.count).toBe(4);
    const last = samples[samples.length - 1];
    expect([last.errors, last.failedChecks]).toEqual([4, 8]);
  });
  it('per-request table and the p95 threshold verdict', async () => {
    const pass = await runLoad([item('/ok'), item('/fail')], { maps: [{ base }], send: sendRequest, allowedOrigins: [base], vus: 1, durationSeconds: 30, rps: 0, iterations: 5, p95ThresholdMs: 60000 });
    expect(pass.perRequest.map((r) => [r.name, r.requests, r.errors, r.errorRate])).toEqual([['/ok', 5, 0, 0], ['/fail', 5, 5, 1]]);
    for (const r of pass.perRequest) {
      expect(r.latencyMs.max).toBeGreaterThanOrEqual(r.latencyMs.p90);
      expect(r.latencyMs.p90).toBeGreaterThanOrEqual(r.latencyMs.min);
      expect(r.rps).toBeGreaterThan(0);
    }
    expect(pass.threshold).toEqual({ p95ThresholdMs: 60000, p95Ms: pass.latencyMs.p95, pass: true });
    const fail = await runLoad([item('/slow')], { maps: [{ base }], send: sendRequest, allowedOrigins: [base], vus: 1, durationSeconds: 30, rps: 0, iterations: 3, p95ThresholdMs: 5 });
    expect(fail.threshold, JSON.stringify(fail)).toMatchObject({ pass: false });
    const none = await runLoad([item('/ok')], { maps: [{ base }], send: sendRequest, allowedOrigins: [base], vus: 1, durationSeconds: 30, rps: 0, iterations: 1 });
    expect(none.threshold).toBeUndefined();
  });
  it('rejects an invalid profile with the CLI message', async () => {
    await expect(runLoad([item('/ok')], { maps: [{ base }], send: sendRequest, allowedOrigins: [base], kind: 'ramp', vus: 2, durationSeconds: 10, rps: 0, iterations: 3 })).rejects.toThrow('--iterations only works with the fixed profile');
  });
});
