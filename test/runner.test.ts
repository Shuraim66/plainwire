import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkStatus, runCollection } from '../src/runner/runner';
import { newRequest } from '../src/model/schema';
import { ResponseData, sendRequest, Sender } from '../src/http/send';

const resp = (status: number, extra: Partial<ResponseData> = {}): ResponseData => ({
  ok: status < 300, status, statusText: '', timeMs: 1, sizeBytes: 0, headers: [], contentType: '', body: '', binary: false, truncated: false, ...extra,
});

describe('runner logic', () => {
  it('checkStatus: explicit expect vs default 2xx vs network error', () => {
    const r = newRequest('x');
    expect(checkStatus(r, resp(204)).passed).toBe(true);
    expect(checkStatus(r, resp(404)).passed).toBe(false);
    r.expect = { status: 404 };
    expect(checkStatus(r, resp(404))).toEqual({ passed: true, expected: '404' });
    expect(checkStatus(r, resp(0, { error: 'ECONNREFUSED' })).passed).toBe(false);
  });

  it('runs sequentially, reports pass/fail, load errors, unresolved vars, cancel', async () => {
    const a = newRequest('a', 'GET', '{{base}}/a');
    const b = newRequest('b', 'GET', '{{base}}/b');
    b.expect = { status: 201 };
    const c = newRequest('c', 'GET', '{{base}}/{{missing}}');
    const order: string[] = [];
    const send: Sender = async (req) => {
      order.push(req.url);
      return resp(req.url.endsWith('/b') ? 200 : 200);
    };
    const seen: number[] = [];
    const s = await runCollection(
      [
        { file: 'a', label: 'a', request: a },
        { file: 'b', label: 'b', request: b },
        { file: 'x', label: 'x', loadError: 'invalid JSON' },
        { file: 'c', label: 'c', request: c },
      ],
      [{ base: 'http://h' }],
      send,
      { onResult: (_r, i) => seen.push(i) },
    );
    expect(order).toEqual(['http://h/a', 'http://h/b', 'http://h/{{missing}}']);
    expect(s.results.map((r) => r.passed)).toEqual([true, false, false, true]);
    expect(s.results[2].message).toBe('invalid JSON');
    expect(s.results[3].message).toMatch(/unresolved: \{\{missing\}\}/);
    expect(s.passed).toBe(2);
    expect(s.failed).toBe(2);
    expect(seen).toEqual([0, 1, 2, 3]);

    let n = 0;
    const s2 = await runCollection([{ file: 'a', label: 'a', request: a }, { file: 'b', label: 'b', request: b }], [], send, { isCancelled: () => n++ > 0 });
    expect(s2.cancelled).toBe(true);
    expect(s2.results).toHaveLength(1);
  });
});

describe('sendRequest against a local server (no external network)', () => {
  let server: http.Server;
  let base = '';
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url === '/created') {
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ method: req.method, body, auth: req.headers.authorization ?? null }));
        } else if (req.url === '/bin') {
          res.writeHead(200, { 'content-type': 'image/png' });
          res.end(Buffer.from([1, 2, 3]));
        } else if (req.url === '/slow') {
          setTimeout(() => res.end('late'), 500);
        } else {
          res.writeHead(404);
          res.end('nope');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  it('sends body/headers and reads response', async () => {
    const r = await sendRequest({ method: 'POST', url: `${base}/created`, headers: [['Authorization', 'Bearer t']], body: '{"a":1}', missingVars: [] });
    expect(r.status).toBe(201);
    expect(JSON.parse(r.body)).toEqual({ method: 'POST', body: '{"a":1}', auth: 'Bearer t' });
    expect(r.sizeBytes).toBeGreaterThan(0);
    expect(r.headers.some(([k]) => k === 'content-type')).toBe(true);
  });
  it('binary and 404', async () => {
    expect((await sendRequest({ method: 'GET', url: `${base}/bin`, headers: [], missingVars: [] })).binary).toBe(true);
    expect((await sendRequest({ method: 'GET', url: `${base}/x`, headers: [], missingVars: [] })).status).toBe(404);
  });
  it('timeout and connection errors become error responses', async () => {
    const t = await sendRequest({ method: 'GET', url: `${base}/slow`, headers: [], missingVars: [] }, { timeoutMs: 50 });
    expect(t.status).toBe(0);
    expect(t.error).toMatch(/Timed out/);
    const c = await sendRequest({ method: 'GET', url: 'http://127.0.0.1:1/', headers: [], missingVars: [] }, { timeoutMs: 2000 });
    expect(c.status).toBe(0);
    expect(c.error).toBeTruthy();
  });
});
