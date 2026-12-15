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
    await expect(runLoad([item('/ok')], { vus: 101, durationSeconds: 1, rps: 0, maps: [{ base }], send: sendRequest, allowedOrigins: [base] })).rejects.toThrow(/--vus must be 1 to 100/);
  });
});
