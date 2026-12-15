import { describe, expect, it } from 'vitest';
import { loadCsp } from '../src/ui/csp';
import { loadWebview } from './helpers/webview';

type Inp = { value: string; disabled: boolean; click(): void; dispatchEvent(e: unknown): boolean };
const caps = { maxVus: 100, minDurationSeconds: 1, maxDurationSeconds: 600, maxRps: 1000, maxRequests: 1000000 };

describe('load test panel webview', () => {
  it('form validates against the caps and posts start', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'orders', env: 'dev', requests: 3, skipped: 1, caps });
    expect(h.text()).toContain('3 HTTP requests, 1 skipped');
    const vus = h.document.querySelector('input[aria-label="Virtual users"]') as unknown as Inp;
    vus.value = '101';
    vus.dispatchEvent(new h.window.Event('input'));
    expect(h.document.getElementById('val')!.textContent).toBe('VUs must be 1 to 100');
    expect((h.document.getElementById('start') as unknown as Inp).disabled).toBe(true);
    vus.value = '5';
    vus.dispatchEvent(new h.window.Event('input'));
    (h.document.getElementById('start') as unknown as Inp).click();
    expect(h.posted).toContainEqual({ type: 'start', vus: 5, duration: 10, rps: 0 });
    await h.close();
  });
  it('live samples show cards, chart and Stop; the report shows total, errors %, p50, p95, p99, avg rps', async () => {
    const h = await loadWebview('load.js');
    await h.post({ type: 'init', title: 'orders', env: null, requests: 1, skipped: 0, caps });
    await h.post({ type: 'started', vus: 2, duration: 5, rps: 0, origins: ['http://127.0.0.1:3000'] });
    await h.post({ type: 'sample', sample: { t: 1, vus: 2, requests: 50, errors: 5, rps: 50, p50: 3, p95: 9, errorRate: 0.1 } });
    expect(h.document.querySelector('canvas#chart')).not.toBeNull();
    expect(h.text()).toContain('10.0%');
    (h.document.getElementById('stop') as unknown as Inp).click();
    expect(h.posted).toContainEqual({ type: 'stop' });
    await h.post({ type: 'report', report: { vus: 2, durationSeconds: 5, targetRps: 0, requests: 250, errors: 25, errorRate: 0.1, rps: 50, latencyMs: { min: 1, mean: 4, p50: 3, p95: 9, p99: 12.5, max: 20 }, status: { 200: 225, 500: 25 }, topErrors: [{ reason: 'status 500, expected 2xx', count: 25 }], skipped: 0, stoppedAtRequestCap: false, stoppedByUser: true } });
    const cards = [...h.document.querySelectorAll('.card')].map((c) => c.textContent);
    expect(cards).toEqual(['250requests', '10.0%errors', '3.0 msp50', '9.0 msp95', '12.5 msp99', '50.0avg req/s']);
    expect(h.text()).toContain('Stopped early.');
    expect(h.document.getElementById('start')).not.toBeNull();
    await h.close();
  });
  it('CSP: nonce scripts only, no inline styles', () => {
    expect(loadCsp('vscode-resource:', 'N')).toBe("default-src 'none'; style-src vscode-resource:; script-src 'nonce-N'; img-src vscode-resource: data:;");
  });
});
