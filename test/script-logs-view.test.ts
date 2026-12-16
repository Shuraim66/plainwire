import { describe, expect, it } from 'vitest';
import { httpRequest, loadWebview } from './helpers/webview';
import { runCollection } from '../src/runner/runner';
import { resultRow } from '../src/ui/runnerView';
import { htmlReport } from '../src/runner/htmlReport';
import { parseRequest } from '../src/model/schema';
import type { Sender } from '../src/http/send';

const ok: Sender = async () => ({ ok: true, status: 200, statusText: 'OK', timeMs: 1, sizeBytes: 2, headers: [], contentType: 'application/json', body: '{}', binary: false, truncated: false });
const req = parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'r', method: 'GET', url: 'http://localhost/x', headers: [], body: { type: 'none' }, auth: { type: 'none' }, scripts: { pre: "console.log('hello <b>', pw.variables.get('k'))", post: "console.log('status', pw.response.code)" } }));

describe('script logs are shown', () => {
  it('runner results carry redacted script logs; the runner row and HTML report show them escaped', async () => {
    const s = await runCollection([{ file: 'f', label: 'r', request: req }], [{ k: 'v' }], ok);
    expect(s.results[0].scriptLogs).toEqual(['[pre] hello <b> v', '[post] status 200']);
    const row = resultRow(s.results[0], 0);
    expect(row).toContain('Script logs (2)');
    expect(row).toContain('hello &lt;b&gt; v');
    const html = htmlReport({ ...s, iterations: 1, parallel: 1 } as never, { title: 't', generatedAt: 'now', tool: 'x' });
    expect(html).toContain('Script logs (2)');
    expect(html).toContain('[post] status 200');
    expect(html).not.toContain('hello <b>');
  });

  it('editor response panel has a Logs tab only when there are logs', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    const response = { ok: true, status: 200, statusText: 'OK', timeMs: 1, sizeBytes: 2, headers: [], contentType: 'application/json', body: '{}', binary: false, truncated: false };
    await h.post({ type: 'response', entry: { at: 'now', method: 'GET', url: 'u', env: null, tests: null, response }, history: [], missing: [] });
    const tabs = () => [...h.document.querySelectorAll('#resp .subtabs .st')].map((b) => b.getAttribute('data-tab'));
    expect(tabs()).not.toContain('logs');
    await h.post({ type: 'response', entry: { at: 'now', method: 'GET', url: 'u', env: null, tests: null, response, scriptLogs: ['[pre] a', '[post] <i>b</i>'] }, history: [], missing: [] });
    expect(tabs()).toContain('logs');
    const btn = [...h.document.querySelectorAll('#resp .subtabs .st')].find((b) => b.getAttribute('data-tab') === 'logs') as unknown as { click(): void; textContent: string };
    expect(btn.textContent).toContain('2');
    btn.click();
    await new Promise((r) => setTimeout(r, 0));
    const pre = h.document.querySelector('pre.script-logs');
    expect(pre?.textContent).toBe('[pre] a\n[post] <i>b</i>');
    expect(pre?.querySelector('i')).toBeNull();
    await h.close();
  });
  it('a request with scripts shows a labelled Script logs tab even when nothing was logged', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ scripts: { post: 'pw.test("a", () => {})' } }), file: 'a.json' });
    const response = { ok: true, status: 200, statusText: 'OK', timeMs: 1, sizeBytes: 2, headers: [], contentType: 'application/json', body: '{}', binary: false, truncated: false };
    const tests = { passed: true, statusPassed: true, expectedStatus: '2xx', checks: [{ label: 'post-request test: a', passed: true, expected: 'pass', received: 'pass' }] };
    await h.post({ type: 'response', entry: { at: 'now', method: 'GET', url: 'u', env: null, tests, response, scriptsRan: true }, history: [], missing: [] });
    const btn = (t: string) => [...h.document.querySelectorAll('#resp .subtabs .st')].find((b) => b.getAttribute('data-tab') === t) as unknown as { click(): void; textContent: string };
    expect(btn('logs').textContent).toContain('Script logs');
    btn('logs').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.text()).toContain('The scripts logged nothing.');
    btn('tests').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.text()).toContain('post-request test: a');
    await h.close();
  });
});
