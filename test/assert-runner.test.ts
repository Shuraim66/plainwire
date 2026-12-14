import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCollection } from '../src/runner/runner';
import { newRequest } from '../src/model/schema';
import { ResponseData, Sender } from '../src/http/send';
import { Redactor } from '../src/security/redact';
import { failureDetail, resultRow } from '../src/ui/runnerView';

const resp = (o: Partial<ResponseData>): ResponseData => ({
  ok: true, status: 200, statusText: 'OK', timeMs: 10, sizeBytes: 0, headers: [], contentType: 'application/json', body: '', binary: false, truncated: false, ...o,
});

describe('runner: declarative assertions', () => {
  it('status ok but a failing assertion fails the run row with expected vs received', async () => {
    const r = newRequest('a', 'GET', 'http://h/a');
    r.expect = { status: 200, maxTimeMs: 50, assertions: [
      { source: 'json', path: '$.id', op: 'equals', value: 42 },
      { source: 'header', name: 'content-type', op: 'contains', value: 'json' },
    ] };
    const send: Sender = async () => resp({ body: '{"id":41}', headers: [['Content-Type', 'application/json']], timeMs: 80 });
    const s = await runCollection([{ file: 'a', label: 'a', request: r }], [], send);
    const row = s.results[0];
    expect(row.passed).toBe(false);
    expect(row.expected).toBe('200');
    expect(row.message).toBe('json $.id equals: expected 42, received 41; time maxTimeMs: expected <= 50 ms, received 80 ms');
    expect(row.assertions?.map((c) => c.passed)).toEqual([false, true, false]);
    expect(failureDetail(row)).toBe(row.message);
    expect(resultRow(row, 0)).toContain('json $.id equals: expected 42, received 41');
  });

  it('passing assertions are summarised; requests without expect have no assertions field', async () => {
    const a = newRequest('a', 'GET', 'http://h/a');
    a.expect = { assertions: [{ source: 'body', op: 'contains', value: 'ok' }] };
    const b = newRequest('b', 'GET', 'http://h/b');
    const s = await runCollection([{ file: 'a', label: 'a', request: a }, { file: 'b', label: 'b', request: b }], [], async () => resp({ body: 'ok' }));
    expect(s.results.map((x) => x.passed)).toEqual([true, true]);
    expect(resultRow(s.results[0], 0)).toContain('1/1 checks passed');
    expect(s.results[1].assertions).toBeUndefined();
  });

  it('secret-looking fields and registered secrets are masked in results', async () => {
    const r = newRequest('a', 'GET', 'http://h/a');
    r.expect = { assertions: [
      { source: 'json', path: '$.access_token', op: 'equals', value: 'x' },
      { source: 'header', name: 'Set-Cookie', op: 'equals', value: 'x' },
      { source: 'json', path: '$.note', op: 'equals', value: 'x' },
    ] };
    const redactor = new Redactor();
    redactor.add('reg-secret-123');
    const send: Sender = async () => resp({ body: '{"access_token":"tok-abc-999","note":"has reg-secret-123 inside"}', headers: [['Set-Cookie', 'sid=cookie-val-1']] });
    const s = await runCollection([{ file: 'a', label: 'a', request: r }], [], send, { redactor });
    const all = JSON.stringify(s);
    for (const leak of ['tok-abc-999', 'cookie-val-1', 'reg-secret-123']) expect(all).not.toContain(leak);
    expect(s.results[0].assertions?.[0]).toEqual({ label: 'json $.access_token equals', passed: false, expected: '<masked>', received: '<masked>' });
    expect(s.results[0].assertions?.[2].received).toBe('"has <masked> inside"');
  });

  it('transport error: every assertion fails with "no response"', async () => {
    const r = newRequest('a', 'GET', 'http://h/a');
    r.expect = { assertions: [{ source: 'body', op: 'contains', value: 'x' }] };
    const s = await runCollection([{ file: 'a', label: 'a', request: r }], [], async () => resp({ status: 0, error: 'ECONNREFUSED', ok: false }));
    expect(s.results[0].message).toBe('ECONNREFUSED; body contains: expected "x", received no response');
  });
});

describe('editor webview script safety', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'media', 'editor.js'), 'utf8');
  it('never assigns HTML strings (innerHTML/outerHTML/insertAdjacentHTML/document.write)', () => {
    const code = js.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    expect(code).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
  it('has the OAuth2 auth form, the Tests editor and the response tests view', () => {
    expect(js).toContain("['oauth2', 'OAuth2']");
    expect(js).toContain('function testsEditor()');
    expect(js).toContain('function testsView(');
  });
});
