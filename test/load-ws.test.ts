// WebSocket load test engine: connections follow the profile, template messages with dynamic vars,
// echo latency matching, disconnects, rate cap, Stop closes cleanly.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import type { AddressInfo } from 'node:net';
import { runWsLoad, validateWsSettings, WsLoadSample, wsPlannedRate } from '../src/load/wsEngine';
import { Redactor } from '../src/security/redact';
import type { PreparedStream } from '../src/stream/prepare';

let wss: WebSocketServer;
let url = '';
const received: string[] = [];
const closeCodes: number[] = [];
let maxOpen = 0;
let open = 0;

beforeAll(async () => {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
  wss.on('connection', (ws, req) => {
    open++; maxOpen = Math.max(maxOpen, open);
    const mode = new URL(req.url ?? '/', 'http://x').pathname;
    ws.on('message', (d) => {
      received.push(String(d));
      if (mode === '/echo') ws.send(String(d));
      else if (mode === '/wrap') ws.send(`echo ${String(d)}`);
      else if (mode === '/drop') ws.close(4001, 'go away');
    });
    ws.on('close', (code) => { open--; closeCodes.push(code); });
  });
});
afterAll(() => new Promise<void>((r) => wss.close(() => r())));

const target = (path: string): PreparedStream => ({ url: url + path, headers: [], subprotocols: [], missingVars: [], verifyTls: true, timeoutMs: 3000 });

describe('WebSocket load', () => {
  it('validates settings', () => {
    expect(validateWsSettings({ message: 'x', sendIntervalMs: 5, expectEcho: false })).toMatch(/Send interval/);
    expect(validateWsSettings({ message: '', sendIntervalMs: 100, expectEcho: true })).toMatch(/needs a message/);
    expect(validateWsSettings({ message: 'x'.repeat(70_000), sendIntervalMs: 100, expectEcho: false })).toMatch(/at most 64 KB/);
    expect(validateWsSettings({ message: 'x', sendIntervalMs: 100, expectEcho: true })).toBeUndefined();
    expect(wsPlannedRate(10, 100)).toBe(100);
  });

  it('fixed: N connections, templated messages with {{$uuid}} / {{$vu}} / env vars, echo latency, clean close', async () => {
    received.length = 0; closeCodes.length = 0; maxOpen = 0;
    const samples: WsLoadSample[] = [];
    const red = new Redactor();
    const r = await runWsLoad({
      profile: { kind: 'fixed', vus: 5, durationSeconds: 2, rps: 0 },
      settings: { message: '{"action":"subscribe","id":"{{$uuid}}","vu":{{$vu}},"n":{{$iteration}},"ch":"{{channel}}"}', sendIntervalMs: 100, expectEcho: true },
      target: target('/echo'), maps: [{ channel: 'odds' }], redactor: red, onSample: (s) => samples.push(s),
    });
    expect(r.kind).toBe('websocket');
    expect(r.ws.connectionsOpened).toBe(5);
    expect(r.ws.peakConnections).toBe(5);
    expect(maxOpen).toBe(5);
    expect(r.ws.sent).toBeGreaterThan(40);
    expect(r.ws.received).toBeGreaterThanOrEqual(r.ws.sent - 5);
    expect(r.ws.echoMatched).toBeGreaterThan(40);
    expect(r.ws.echoMs!.p95).toBeGreaterThanOrEqual(0);
    expect(r.latencyMs).toEqual(r.ws.echoMs);
    expect(r.errors).toBe(0);
    expect(r.ws.disconnects).toBe(0);
    const msgs = received.map((x) => JSON.parse(x));
    expect(new Set(msgs.map((m) => m.id)).size).toBe(msgs.length);
    expect(msgs[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(msgs.map((m) => m.vu))).toEqual(new Set([1, 2, 3, 4, 5]));
    expect(msgs.every((m) => m.ch === 'odds')).toBe(true);
    expect(samples.length).toBeGreaterThanOrEqual(2);
    expect(samples.at(-1)!.received).toBe(r.ws.received);
    expect(r.status['close 1000']).toBe(5);
    await new Promise((res) => setTimeout(res, 100));
    expect(closeCodes.filter((c) => c === 1000).length).toBe(5);
  });

  it('echo wrapped by the server (contains) still matches; without echo, latency is connect time', async () => {
    const a = await runWsLoad({ profile: { kind: 'fixed', vus: 2, durationSeconds: 1, rps: 0 }, settings: { message: 'm-{{$uuid}}', sendIntervalMs: 100, expectEcho: true }, target: target('/wrap'), maps: [] });
    expect(a.ws.echoMatched).toBeGreaterThan(5);
    const b = await runWsLoad({ profile: { kind: 'fixed', vus: 2, durationSeconds: 1, rps: 0 }, settings: { message: 'x', sendIntervalMs: 100, expectEcho: false }, target: target('/silent'), maps: [] });
    expect(b.ws.echoMs).toBeUndefined();
    expect(b.latencyMs).toEqual(b.ws.connectMs);
    expect(b.ws.received).toBe(0);
  });

  it('echo timeouts count as errors', async () => {
    const r = await runWsLoad({ profile: { kind: 'fixed', vus: 1, durationSeconds: 2, rps: 0 }, settings: { message: 'x', sendIntervalMs: 200, expectEcho: true, echoTimeoutMs: 300 }, target: target('/silent'), maps: [] });
    expect(r.ws.echoTimeouts).toBeGreaterThan(2);
    expect(r.errors).toBe(r.ws.echoTimeouts);
    expect(r.topErrors[0].reason).toMatch(/echo not received within 300 ms/);
  });

  it('server-side closes are disconnects (and reconnects follow the profile)', async () => {
    const r = await runWsLoad({ profile: { kind: 'fixed', vus: 2, durationSeconds: 1, rps: 0 }, settings: { message: 'x', sendIntervalMs: 100, expectEcho: false }, target: target('/drop'), maps: [] });
    expect(r.ws.disconnects).toBeGreaterThanOrEqual(2);
    expect(r.ws.connectionsOpened).toBeGreaterThan(2);
    expect(r.topErrors[0].reason).toMatch(/disconnected: 4001 go away/);
    expect(r.status['close 4001']).toBeGreaterThanOrEqual(2);
  });

  it('connect failures counted; reasons are redacted', async () => {
    const red = new Redactor();
    red.add('s3cr3t-tok');
    const r = await runWsLoad({ profile: { kind: 'fixed', vus: 1, durationSeconds: 1, rps: 0 }, settings: { message: '', sendIntervalMs: 100, expectEcho: false },
      target: { ...target(''), url: 'ws://127.0.0.1:1/?t=s3cr3t-tok' }, maps: [], redactor: red });
    expect(r.ws.connectFailures).toBeGreaterThan(0);
    expect(r.ws.connectionsOpened).toBe(0);
    expect(r.errorRate).toBe(1);
    expect(JSON.stringify(r)).not.toContain('s3cr3t-tok');
  });

  it('rate cap limits total messages/s; Stop ends early and closes cleanly', async () => {
    let stop = false;
    setTimeout(() => { stop = true; }, 1000);
    closeCodes.length = 0;
    const r = await runWsLoad({ profile: { kind: 'fixed', vus: 4, durationSeconds: 10, rps: 20 }, settings: { message: 'x', sendIntervalMs: 10, expectEcho: false }, target: target('/silent'), maps: [], shouldStop: () => stop });
    expect(r.stoppedByUser).toBe(true);
    expect(r.durationSeconds).toBeLessThan(4);
    expect(r.ws.sent).toBeLessThanOrEqual(25);
    expect(r.ws.rateSkipped).toBeGreaterThan(0);
    await new Promise((res) => setTimeout(res, 100));
    expect(closeCodes.length).toBe(4);
    expect(closeCodes.every((c) => c === 1000)).toBe(true);
  });

  it('ramp profile: connections climb toward the target', async () => {
    const samples: WsLoadSample[] = [];
    const r = await runWsLoad({ profile: { kind: 'ramp', vus: 6, durationSeconds: 1, rampUpSeconds: 2, rampDownSeconds: 0, rps: 0 }, settings: { message: '', sendIntervalMs: 1000, expectEcho: false }, target: target('/silent'), maps: [], onSample: (s) => samples.push(s) });
    expect(r.ws.peakConnections).toBe(6);
    expect(samples[0].vus).toBeLessThan(6);
    expect(r.profile).toBe('ramp');
  });

  it('invalid profile / settings throw', async () => {
    await expect(runWsLoad({ profile: { kind: 'fixed', vus: 1001, durationSeconds: 1, rps: 0 }, settings: { message: 'x', sendIntervalMs: 100, expectEcho: false }, target: target(''), maps: [] })).rejects.toThrow(/--vus must be 1 to 1000/);
    await expect(runWsLoad({ profile: { kind: 'fixed', vus: 1, durationSeconds: 1, rps: 0 }, settings: { message: 'x', sendIntervalMs: 1, expectEcho: false }, target: target(''), maps: [] })).rejects.toThrow(/Send interval/);
  });
});
