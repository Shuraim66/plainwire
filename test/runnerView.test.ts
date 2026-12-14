import { describe, expect, it } from 'vitest';
import type { RunResult } from '../src/runner/runner';
import { failureDetail, methodBadge, resultRow, runnerBody, runnerDocument } from '../src/ui/runnerView';

const r = (o: Partial<RunResult>): RunResult => ({ label: 'x', file: '/f', method: 'GET', url: 'http://a', status: 200, expected: '2xx', passed: true, timeMs: 12, ...o });
const evil = '<img src=x onerror=alert(1)>';

describe('runnerView', () => {
  it('escapes malicious names, env, title, messages, methods', () => {
    const html = runnerBody({ title: evil, env: evil, total: 1, results: [r({ label: evil, method: evil, passed: false, status: 0, message: evil })] });
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(methodBadge('"><x')).toContain('class="m OTHER"');
  });
  it('renders expected vs received for failures', () => {
    expect(failureDetail(r({ status: 404, expected: '200', passed: false }))).toBe('expected 200, received 404');
    expect(failureDetail(r({ status: 0, expected: '2xx', passed: false, message: 'ECONNREFUSED' }))).toBe('expected 2xx, received no response - ECONNREFUSED');
    const row = resultRow(r({ status: 404, expected: '200', passed: false }), 0);
    expect(row).toContain('class="fail"');
    expect(row).toContain('expected 200, received 404');
    expect(resultRow(r({}), 0)).not.toContain('expected');
  });
  it('shows DEL for DELETE badge', () => {
    expect(methodBadge('DELETE')).toBe('<span class="m DELETE">DEL</span>');
  });
  it('summary counts, progress and cancelled', () => {
    const results = [r({}), r({ passed: false, status: 500 }), r({})];
    const running = runnerBody({ title: 't', env: 'dev', total: 5, results });
    expect(running).toContain('Running 3 / 5');
    expect(running).toContain('value="3" max="5"');
    const done = runnerBody({ title: 't', env: 'dev', total: 5, results, summary: { results, passed: 2, failed: 1, totalMs: 345, cancelled: true } });
    expect(done).toContain('Passed<b class="ok">2</b>');
    expect(done).toContain('Failed<b class="err">1</b>');
    expect(done).toContain('345 ms');
    expect(done).toContain('Cancelled');
  });
  it('document keeps strict CSP and no scripts', () => {
    const doc = runnerDocument({ title: 't', env: undefined, total: 0, results: [] }, 'vscode-resource:', ['a.css', 'b.css']);
    expect(doc).toContain("default-src 'none'; style-src vscode-resource:;");
    expect(doc).not.toMatch(/<script|style=/);
    expect(doc.indexOf('a.css')).toBeLessThan(doc.indexOf('b.css'));
  });
});
