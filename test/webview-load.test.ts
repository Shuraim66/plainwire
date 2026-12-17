import { describe, expect, it } from 'vitest';
import { loadCsp } from '../src/ui/csp';
import { loadWebview } from './helpers/webview';

type Inp = { value: string; disabled: boolean; click(): void; dispatchEvent(e: unknown): boolean };
const caps = { maxVus: 1000, warnVus: 100, minDurationSeconds: 1, maxDurationSeconds: 600, maxRps: 1000, maxRequests: 1000000 };
/* eslint-disable @typescript-eslint/no-explicit-any */

describe('load test panel webview', () => {
  const lastCheck = (h: { posted: Record<string, unknown>[] }) => h.posted.filter((m) => m.type === 'check').pop() as { seq: number; profile: Record<string, unknown> };
  const setVal = (h: any, label: string, v: string) => { const el = h.document.querySelector(`[aria-label="${label}"]`); el.value = v; el.dispatchEvent(new h.window.Event(el.tagName === 'SELECT' ? 'change' : 'input')); };

  it('form posts check on every change; the host verdict enables Start; Start posts the profile', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'orders', env: 'dev', requests: 3, skipped: 1, caps });
    expect(h.text()).toContain('3 HTTP requests, 1 skipped');
    expect((h.document.getElementById('start') as unknown as Inp).disabled).toBe(true); // pending check
    setVal(h, 'Virtual users', '1001');
    await h.post({ type: 'checked', seq: lastCheck(h).seq, error: 'VUs must be 1 to 1000' });
    expect(h.document.getElementById('val')!.textContent).toBe('VUs must be 1 to 1000');
    expect((h.document.getElementById('start') as unknown as Inp).disabled).toBe(true);
    setVal(h, 'Virtual users', '5');
    expect(lastCheck(h).profile).toEqual({ kind: 'fixed', vus: 5, durationSeconds: 10, rps: 0 });
    await h.post({ type: 'checked', seq: lastCheck(h).seq, error: '', warning: '', totalSeconds: 10 });
    expect(h.document.getElementById('total')!.textContent).toBe('Runs for 10 s in total.');
    // Start sits in its own action row under the aligned field grid, not inside it.
    expect(h.document.querySelector('.controls #start')).toBeNull();
    expect(h.document.querySelector('.actions #start')).not.toBeNull();
    expect(h.document.querySelectorAll('.controls .field small').length).toBe(h.document.querySelectorAll('.controls .field').length);
    (h.document.getElementById('start') as unknown as Inp).click();
    expect(h.posted).toContainEqual({ type: 'start', profile: { kind: 'fixed', vus: 5, durationSeconds: 10, rps: 0 } });
    await h.close();
  });

  it('an older check answer is ignored', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'o', env: null, requests: 1, skipped: 0, caps });
    const first = lastCheck(h).seq;
    setVal(h, 'Virtual users', '2');
    await h.post({ type: 'checked', seq: first, error: 'stale' });
    expect((h.document.getElementById('val') as any).hidden).toBe(true);
    await h.close();
  });

  it('profiles: Ramp up / Spike / Peak fields, iterations mode, think time and p95 threshold in the profile', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'o', env: null, requests: 1, skipped: 0, caps });
    const labels = () => [...h.document.querySelectorAll('.controls .field > span')].map((e) => e.textContent);
    expect(labels()).toEqual(['Profile', 'Virtual users', 'Run for', 'Duration (s)', 'Think time (ms)', 'Rate cap (req/s)', 'p95 threshold (ms)']);
    setVal(h, 'Run for', 'iterations');
    setVal(h, 'Iterations', '50');
    setVal(h, 'Think time (ms)', '250');
    setVal(h, 'p95 threshold (ms)', '300');
    expect(lastCheck(h).profile).toEqual({ kind: 'fixed', vus: 1, durationSeconds: 600, iterations: 50, thinkTimeMs: 250, rps: 0, p95ThresholdMs: 300 });
    setVal(h, 'Profile', 'ramp');
    expect(labels().slice(0, 5)).toEqual(['Profile', 'Target VUs', 'Ramp-up (s)', 'Hold (s)', 'Ramp-down (s)']);
    setVal(h, 'Ramp-up (s)', '30');
    expect(lastCheck(h).profile).toMatchObject({ kind: 'ramp', rampUpSeconds: 30, durationSeconds: 20, rampDownSeconds: 10 });
    expect(lastCheck(h).profile.iterations).toBeUndefined();
    setVal(h, 'Profile', 'spike');
    expect(labels().slice(0, 4)).toEqual(['Profile', 'Peak VUs', 'Base VUs', 'Duration (s)']);
    setVal(h, 'Base VUs', '3');
    expect(lastCheck(h).profile).toMatchObject({ kind: 'spike', baseVus: 3 });
    setVal(h, 'Profile', 'peak');
    expect(lastCheck(h).profile.kind).toBe('peak');
    await h.close();
  });

  it('more than 100 VUs shows the high-load warning from the host', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'o', env: null, requests: 1, skipped: 0, caps });
    setVal(h, 'Virtual users', '500');
    await h.post({ type: 'checked', seq: lastCheck(h).seq, error: '', warning: 'High load: 500 virtual users (more than 100).', totalSeconds: 10 });
    const w = h.document.getElementById('warn') as any;
    expect(w.hidden).toBe(false);
    expect(w.textContent).toContain('High load: 500');
    await h.close();
  });

  it('live samples: cards (total, req/s, avg, error rate), chart metric dropdown (Avg..90th), Stop', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'orders', env: null, requests: 1, skipped: 0, caps });
    await h.post({ type: 'started', totalSeconds: 5, maxVus: 2, origins: ['http://127.0.0.1:3000'] });
    await h.post({ type: 'sample', sample: { t: 1, vus: 2, targetVus: 2, requests: 50, errors: 5, rps: 50, p50: 3, p95: 9, avg: 4, min: 1, max: 12, p90: 8, p99: 11, errorRate: 0.1 } });
    await h.post({ type: 'sample', sample: { t: 2, vus: 2, targetVus: 2, requests: 100, errors: 5, rps: 50, p50: 3, p95: 9, avg: 6, min: 1, max: 12, p90: 8, p99: 11, errorRate: 0 } });
    expect(h.document.querySelector('canvas#chart')).not.toBeNull();
    const cards = [...h.document.querySelectorAll('.card')].map((c) => c.textContent);
    expect(cards).toEqual(['100total requests', '50.0req/s', '5.0 msavg response', '5.0%HTTP error rate', '0.0%failed checks', '2 / 2VUs']);
    const metric = h.document.getElementById('metric') as any;
    expect([...metric.options].map((o: any) => o.textContent)).toEqual(['Avg', 'Min', 'Max', '99th', '95th', '90th']);
    metric.value = 'p99';
    metric.dispatchEvent(new h.window.Event('change'));
    expect(h.document.querySelector('.legend')!.textContent).toContain('99th ms');
    (h.document.getElementById('stop') as unknown as Inp).click();
    expect(h.posted).toContainEqual({ type: 'stop' });
    await h.close();
  });

  it('report: summary cards, PASS/FAIL against the p95 threshold, per-request table', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'orders', env: null, requests: 2, skipped: 0, caps });
    await h.post({ type: 'started', totalSeconds: 5, maxVus: 2, origins: [] });
    const lat = { min: 1, mean: 4, p50: 3, p90: 8, p95: 9, p99: 12.5, max: 20 };
    await h.post({ type: 'report', report: { vus: 2, maxVus: 2, profile: 'ramp', iterations: 125, durationSeconds: 5, targetRps: 0, requests: 250, errors: 25, errorRate: 0.1, failedChecks: 125, failedCheckRate: 0.5, rps: 50, latencyMs: lat, status: { 200: 225, 500: 25 }, topErrors: [{ reason: 'assertion $.ok equals true', count: 125, kind: 'check' }, { reason: 'status 500, expected 2xx', count: 25, kind: 'http' }], skipped: 0, stoppedAtRequestCap: false, stoppedByUser: true,
      perRequest: [{ name: 'list', requests: 125, errors: 0, errorRate: 0, failedChecks: 125, failedCheckRate: 1, rps: 25, latencyMs: lat }, { name: 'create', requests: 125, errors: 25, errorRate: 0.2, failedChecks: 0, failedCheckRate: 0, rps: 25, latencyMs: lat }],
      threshold: { p95ThresholdMs: 5, p95Ms: 9, pass: false } } });
    const cards = [...h.document.querySelectorAll('.card')].map((c) => c.textContent);
    expect(cards).toEqual(['250total requests', '50.0req/s', '4.0 msavg response', '10.0%HTTP error rate', '50.0%failed checks', '9.0 msp95', 'FAILp95 <= 5 ms']);
    expect(h.document.querySelector('.threshold.fail')!.textContent).toBe('FAIL: p95 9.0 ms > 5 ms');
    const rows = [...h.document.querySelectorAll('table.per-request tr')].map((r) => [...r.children].map((c) => c.textContent));
    expect(rows).toEqual([
      ['Request', 'Total', 'req/s', 'Avg ms', 'Min ms', 'Max ms', '90th ms', 'HTTP error %', 'Failed check %'],
      // All 200s with a failing assertion: 0% HTTP errors, 100% failed checks (not a 100% error rate).
      ['list', '125', '25.0', '4.0', '1.0', '20.0', '8.0', '0.0', '100.0'],
      ['create', '125', '25.0', '4.0', '1.0', '20.0', '8.0', '20.0', '0.0'],
    ]);
    expect(h.text()).toContain('failed checkassertion $.ok equals true');
    expect(h.text()).toContain('HTTP errorstatus 500, expected 2xx');
    expect(h.text()).toContain('Ramp up, up to 2 VUs');
    expect(h.text()).toContain('Stopped early.');
    expect(h.document.getElementById('start')).not.toBeNull();
    await h.close();
  });
  it('chart: hover shows a tooltip with the values of that second; legend says VUs own the left axis', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'o', env: null, requests: 1, skipped: 0, caps });
    await h.post({ type: 'started', totalSeconds: 2, maxVus: 2, origins: ['http://127.0.0.1:1'] });
    await h.post({ type: 'sample', sample: { t: 1, vus: 2, targetVus: 2, requests: 50, errors: 5, rps: 50, p50: 3, p95: 9, avg: 4, min: 1, max: 12, p90: 8, p99: 11, errorRate: 0.1 } });
    const canvas = h.document.getElementById('chart') as any;
    canvas.dispatchEvent(new h.window.MouseEvent('mousemove', { clientX: 200, clientY: 50 }));
    const tip = h.document.getElementById('chart-tip') as any;
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toContain('VUs 2 / 2');
    expect(tip.textContent).toContain('req/s 50.0');
    expect(tip.textContent).toContain('errors 10.0%');
    canvas.dispatchEvent(new h.window.MouseEvent('mouseleave'));
    expect((h.document.getElementById('chart-tip') as any).hidden).toBe(true);
    expect(h.text()).toContain('Hover the chart');
    await h.close();
  });
  it('history: saved runs are listed; ticking two shows Compare with deltas; delete posts ids', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'o', env: null, requests: 1, skipped: 0, caps });
    expect(h.text()).toContain('Finished runs are saved here');
    const e = (id: string, p95: number, rps: number) => ({ id, at: '2026-12-17T10:00:00.000Z', title: 'orders', env: null, origins: [], profile: 'fixed', maxVus: 5, durationSeconds: 10, requests: 100, rps, errorRate: 0, latencyMs: { mean: 5, p90: 8, p95, p99: 12, max: 20 }, stoppedByUser: false });
    await h.post({ type: 'history', entries: [e('a', 10, 100), e('b', 20, 50)] });
    const boxes = () => [...h.document.querySelectorAll('.history-table input[type=checkbox]')] as any[];
    expect(boxes().length).toBe(2);
    boxes()[0].checked = true; boxes()[0].dispatchEvent(new h.window.Event('change'));
    expect(h.document.getElementById('compare')).toBeNull();
    boxes()[1].checked = true; boxes()[1].dispatchEvent(new h.window.Event('change'));
    const cmp = h.document.getElementById('compare')!.textContent!;
    expect(cmp).toContain('20.0 (+100% worse)');
    expect(cmp).toContain('50.0 (-50% worse)');
    (h.document.getElementById('hist-delete') as any).click();
    expect(h.posted).toContainEqual({ type: 'deleteHistory', ids: ['a', 'b'] });
    await h.close();
  });
  it('history: clicking a row opens the saved run (cards, chart, per-request, status, top errors); Back restores; summary-only rows degrade', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'o', env: null, requests: 1, skipped: 0, caps });
    const lat = { min: 1, mean: 4, p50: 3, p90: 8, p95: 9, p99: 12, max: 20 };
    const base = { at: '2026-12-17T10:00:00.000Z', title: 'orders', env: 'dev', origins: [], profile: 'fixed', maxVus: 2, durationSeconds: 2, requests: 100, rps: 50, errorRate: 0.1, latencyMs: lat, stoppedByUser: false };
    await h.post({ type: 'history', entries: [{ ...base, id: 'full', hasDetail: true, failedCheckRate: 0.4 }, { ...base, id: 'old', hasDetail: false }] });
    const rows = () => [...h.document.querySelectorAll('tr.hist-row')] as any[];
    expect(rows().length).toBe(2);
    rows()[0].click();
    expect(h.posted).toContainEqual({ type: 'openHistory', id: 'full' });
    // Ticking the checkbox does not open the row.
    const n = h.posted.length;
    const box = rows()[1].querySelector('input'); box.checked = true; box.dispatchEvent(new h.window.Event('change')); box.click();
    expect(h.posted.slice(n).some((m: any) => m.type === 'openHistory')).toBe(false);
    const report = { ...base, vus: 2, iterations: 50, targetRps: 0, errors: 10, failedChecks: 40, failedCheckRate: 0.4, status: { 200: 90, 503: 10 }, skipped: 0, stoppedAtRequestCap: false,
      topErrors: [{ reason: 'status 503, expected 2xx', count: 10, kind: 'http' }], perRequest: [{ name: 'list', requests: 100, errors: 10, errorRate: 0.1, failedChecks: 40, failedCheckRate: 0.4, rps: 50, latencyMs: lat }] };
    const samples = [{ t: 1, vus: 2, targetVus: 2, requests: 50, errors: 5, failedChecks: 20, rps: 50, p50: 3, p95: 9, avg: 4, min: 1, max: 12, p90: 8, p99: 11, errorRate: 0.1, failedCheckRate: 0.4 },
      { t: 2, vus: 2, targetVus: 2, requests: 100, errors: 10, failedChecks: 40, rps: 50, p50: 3, p95: 9, avg: 4, min: 1, max: 12, p90: 8, p99: 11, errorRate: 0.1, failedCheckRate: 0.4 }];
    await h.post({ type: 'historyDetail', id: 'full', entry: { ...base, id: 'full' }, detail: { report, samples } });
    expect(h.document.getElementById('viewing')!.textContent).toContain('Saved run: orders');
    const cards = [...h.document.querySelectorAll('.card')].map((c) => c.textContent);
    expect(cards).toContain('10.0%HTTP error rate');
    expect(cards).toContain('40.0%failed checks');
    expect(h.document.getElementById('chart')).not.toBeNull();
    expect(h.text()).toContain('503');
    expect(h.text()).toContain('status 503, expected 2xx');
    expect([...h.document.querySelectorAll('table.per-request tbody tr')][0].textContent).toContain('list');
    expect(h.document.querySelector('tr.hist-row.selected')!.getAttribute('data-id')).toBe('full');
    (h.document.getElementById('hist-back') as any).click();
    expect(h.document.getElementById('viewing')).toBeNull();
    expect(h.document.getElementById('chart')).toBeNull();
    // Summary-only (older) row: cards from the summary, a note instead of the tables, no chart.
    await h.post({ type: 'historyDetail', id: 'old', entry: { ...base, id: 'old', thresholdPass: false }, detail: null });
    const c2 = [...h.document.querySelectorAll('.card')].map((c) => c.textContent);
    expect(c2).toEqual(['100total requests', '50.0req/s', '4.0 msavg response', '10.0%HTTP error rate', '-failed checks', '9.0 msp95', 'FAILp95 gate']);
    expect(h.document.getElementById('summary-only')!.textContent).toContain('Only the summary was saved');
    expect(h.document.getElementById('chart')).toBeNull();
    // Deleting the open run closes it.
    await h.post({ type: 'history', entries: [{ ...base, id: 'full', hasDetail: true }] });
    expect(h.document.getElementById('viewing')).toBeNull();
    await h.close();
  });
  it('WebSocket mode: connection fields, message template prefilled, echo toggle; check / start carry ws settings', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', mode: 'websocket', title: 'bets', env: 'dev', requests: 1, skipped: 0, caps, defaultMessage: '{"action":"subscribe","id":"{{$uuid}}"}' });
    const labels = () => [...h.document.querySelectorAll('.controls .field > span:first-child')].map((e) => e.textContent);
    expect(labels()).toEqual(['Profile', 'Connections', 'Duration (s)', 'Send interval (ms)', 'Message rate cap (msg/s)', 'p95 threshold (ms)', 'Message template', 'Expect echo']);
    expect(h.text()).toContain('virtual users are connections');
    expect(h.text()).toContain('Socket.IO and gRPC load tests are not supported');
    expect((h.document.getElementById('ws-message') as any).value).toBe('{"action":"subscribe","id":"{{$uuid}}"}');
    setVal(h, 'Connections', '20');
    setVal(h, 'Send interval (ms)', '250');
    const c = h.posted.filter((m) => m.type === 'check').pop() as any;
    expect(c.profile).toEqual({ kind: 'fixed', vus: 20, durationSeconds: 10, rps: 0 });
    expect(c.ws).toEqual({ message: '{"action":"subscribe","id":"{{$uuid}}"}', sendIntervalMs: 250, expectEcho: false, echoTimeoutMs: 5000 });
    const echo = h.document.getElementById('ws-echo') as any;
    echo.checked = true; echo.dispatchEvent(new h.window.Event('change'));
    expect(labels()).toContain('Echo timeout (ms)');
    setVal(h, 'Profile', 'ramp');
    expect(labels().slice(0, 5)).toEqual(['Profile', 'Target connections', 'Ramp-up (s)', 'Hold (s)', 'Ramp-down (s)']);
    setVal(h, 'Profile', 'spike');
    expect(labels().slice(0, 3)).toEqual(['Profile', 'Peak connections', 'Base connections']);
    setVal(h, 'Profile', 'fixed');
    await h.post({ type: 'checked', seq: lastCheck(h).seq, error: '', warning: '', totalSeconds: 10 });
    (h.document.getElementById('start') as unknown as Inp).click();
    const st = h.posted.filter((m) => m.type === 'start').pop() as any;
    expect(st.ws.expectEcho).toBe(true);
    expect(st.profile.iterations).toBeUndefined();
    expect(st.profile.thinkTimeMs).toBeUndefined();
    await h.close();
  });

  it('WebSocket mode: live cards, chart series, report details, history row and compare', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', mode: 'websocket', title: 'bets', env: null, requests: 1, skipped: 0, caps, defaultMessage: 'x' });
    await h.post({ type: 'started', totalSeconds: 10, maxVus: 3, origins: ['ws://127.0.0.1:9'] });
    await h.post({ type: 'sample', sample: { t: 1, vus: 3, targetVus: 3, requests: 30, errors: 1, failedChecks: 0, rps: 30, p50: 2, p95: 4, avg: 2, min: 1, max: 5, p90: 3, p99: 5, errorRate: 0.03, failedCheckRate: 0, received: 29, recvRate: 29, disconnects: 1 } });
    let t = h.text();
    for (const x of ['connections', 'messages sent', 'received', 'msg/s sent / recv', 'errors', 'disconnects']) expect(t).toContain(x);
    expect(t).toContain('sent msg/s');
    expect(t).toContain('received msg/s');
    const lat = { min: 1, mean: 2, p50: 2, p90: 3, p95: 4, p99: 5, max: 6 };
    const report = { kind: 'websocket', vus: 3, maxVus: 3, profile: 'fixed', iterations: 3, durationSeconds: 10, targetRps: 0, requests: 300, errors: 2, errorRate: 0.006, failedChecks: 0, failedCheckRate: 0, rps: 30, latencyMs: lat,
      status: { 'close 1000': 3, 'close 4001': 1 }, topErrors: [{ reason: 'disconnected: 4001 go away', count: 1, kind: 'http' }], skipped: 0, stoppedAtRequestCap: false, stoppedByUser: true, perRequest: [],
      ws: { connectionsOpened: 4, connectFailures: 0, peakConnections: 3, sent: 300, received: 297, sentPerSecond: 30, receivedPerSecond: 29.7, errors: 2, disconnects: 1, connectMs: lat, expectEcho: true, echoMatched: 297, echoTimeouts: 2, echoMs: lat, sendIntervalMs: 100, rateSkipped: 0 } };
    await h.post({ type: 'report', report });
    t = h.text();
    expect(t).toContain('4 opened, peak 3');
    expect(t).toContain('30.0 / 29.7');
    expect(t).toContain('echo p95');
    expect(t).toContain('Echo latency (297 matched, 2 timed out)');
    expect(t).toContain('close 4001');
    expect(t).toContain('disconnected: 4001 go away');
    expect(t).toContain('Stopped early.');
    const base = { at: '2026-12-18T10:00:00Z', title: 'bets', env: null, origins: ['ws://127.0.0.1:9'], profile: 'fixed', maxVus: 3, durationSeconds: 10, requests: 300, rps: 30, errorRate: 0.006, failedCheckRate: 0, latencyMs: lat, stoppedByUser: false, kind: 'websocket', ws: { connections: 4, received: 297, disconnects: 1, expectEcho: true }, hasDetail: false };
    await h.post({ type: 'history', entries: [{ ...base, id: 'a' }, { ...base, id: 'b', ws: { ...base.ws, disconnects: 2 } }] });
    expect(h.text()).toContain('WebSocket: Fixed, 3 connections, 10 s');
    for (const cb of [...h.document.querySelectorAll('.history-table input[type=checkbox]')] as any[]) { cb.checked = true; cb.dispatchEvent(new h.window.Event('change')); }
    const cmp = h.document.getElementById('compare')!.textContent!;
    expect(cmp).toContain('Disconnects (WebSocket)');
    expect(cmp).toContain('WebSocket');
    await h.post({ type: 'historyDetail', id: 'a', entry: { ...base, id: 'a' }, detail: null });
    expect(h.text()).toContain('4 opened');
    await h.close();
  });

  it('CSP: nonce scripts only, no inline styles', () => {
    expect(loadCsp('vscode-resource:', 'N')).toBe("default-src 'none'; style-src vscode-resource:; script-src 'nonce-N'; img-src vscode-resource: data:;");
  });
});
