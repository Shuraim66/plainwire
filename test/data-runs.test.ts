import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseDataFile, DataFileError } from '../src/runner/data';
import { runIterations, iterationPlan } from '../src/runner/iterations';
import { htmlReport } from '../src/runner/htmlReport';
import { newRequest } from '../src/model/schema';
import type { Sender, ResponseData } from '../src/http/send';
import type { RunItem } from '../src/runner/runner';

const fx = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures', 'data', f), 'utf8');
const expected = JSON.parse(fx('expected.json'));
const resp = (status: number, body = '{}'): ResponseData => ({ ok: status < 400, status, statusText: '', timeMs: 5, sizeBytes: body.length, headers: [['content-type', 'application/json']], contentType: 'application/json', body, binary: false, truncated: false });

describe('data files', () => {
  it('CSV and JSON fixtures parse to the shared expected rows (same fixture as the Go CLI)', () => {
    expect(parseDataFile(fx('users.csv'), 'csv')).toEqual(expected.csv);
    expect(parseDataFile(fx('users.json'), 'json')).toEqual(expected.json);
  });
  it('rejects bad input with clear messages', () => {
    const bad: [string, 'csv' | 'json', RegExp][] = [
      ['', 'csv', /empty/],
      ['a,a\n1,2', 'csv', /duplicate column "a"/],
      ['a,\n1,2', 'csv', /empty name/],
      ['a b\n1', 'csv', /not a valid variable name/],
      ['a,b\n1,2,3', 'csv', /not valid CSV/],
      ['{"a":1}', 'json', /array of objects/],
      ['[1]', 'json', /item 1 is not an object/],
      ['[{"__proto__":1}]', 'json', /not allowed|duplicate|valid/],
      ['[', 'json', /not valid JSON/],
    ];
    for (const [t, k, re] of bad) expect(() => parseDataFile(t, k), t).toThrow(re);
    expect(() => parseDataFile('a\n' + '1\n'.repeat(10001), 'csv')).toThrow(DataFileError);
  });
  it('iteration plan validates counts', () => {
    expect(iterationPlan(undefined)).toEqual({ iterations: 1, parallel: 1 });
    expect(iterationPlan([{}, {}, {}], undefined, 8)).toEqual({ iterations: 3, parallel: 3 });
    expect(() => iterationPlan([], 1)).toThrow(/no rows/);
    expect(() => iterationPlan(undefined, 0)).toThrow(/Iterations/);
    expect(() => iterationPlan(undefined, 2, 17)).toThrow(/Parallel/);
  });
});

describe('runIterations', () => {
  const login = newRequest('login', 'POST', 'https://api.test/login/{{user}}');
  login.body = { type: 'json', content: '{"password":"{{password}}"}' };
  login.capture = [{ var: 'tok', source: 'json', path: '$.token' }];
  const me = newRequest('me', 'GET', 'https://api.test/me?t={{tok}}');
  me.expect = { status: 200 };
  const items: RunItem[] = [{ file: 'login.json', label: 'login', request: login }, { file: 'me.json', label: 'me', request: me }];

  it('one iteration per row, captures chain within an iteration only, data masked when secret-looking, ordered under parallelism', async () => {
    const rows = expected.csv;
    let inflight = 0, peak = 0;
    const seen: string[] = [];
    const send: Sender = async (b) => {
      inflight++; peak = Math.max(peak, inflight);
      seen.push(`${b.method} ${b.url} ${typeof b.body === 'string' ? b.body : ''}`);
      const u = new URL(b.url);
      // bob is slow so ada's iteration finishes first in parallel mode, yet results stay ordered.
      await new Promise((r) => setTimeout(r, u.pathname.includes('bob') ? 30 : 1));
      inflight--;
      if (u.pathname.startsWith('/login/')) return resp(200, JSON.stringify({ token: `T-${u.pathname.split('/')[2]}` }));
      return resp(u.searchParams.get('t') === 'T-ada' ? 200 : 404);
    };
    const emitted: string[] = [];
    const s = await runIterations(items, [], send, { rows, parallel: 2, dataFile: 'users.csv', onResult: (r) => emitted.push(`${r.iteration}:${r.label}`) });
    expect(peak).toBe(2);
    expect(s.results.map((r) => `${r.iteration}:${r.label}:${r.passed}`)).toEqual(['1:login:true', '1:me:true', '2:login:true', '2:me:false']);
    expect(emitted).toEqual(['1:login', '1:me', '2:login', '2:me']);
    expect(seen).toContain('GET https://api.test/me?t=T-bob ');
    expect(s).toMatchObject({ iterations: 2, parallel: 2, passed: 3, failed: 1, dataFile: 'users.csv' });
    // "password" column values are masked everywhere in results.
    expect(JSON.stringify(s)).not.toContain('pw2');
  });

  it('more iterations than rows reuse rows in order; without rows the collection repeats; cancel stops', async () => {
    const urls: string[] = [];
    const send: Sender = async (b) => { urls.push(b.url); return resp(200, '{"token":"x"}'); };
    await runIterations([items[0]], [], send, { rows: [{ user: 'a', password: '' }, { user: 'b', password: '' }], iterations: 3 });
    expect(urls).toEqual(['https://api.test/login/a', 'https://api.test/login/b', 'https://api.test/login/a']);
    const r = await runIterations([{ file: 'p', label: 'p', request: newRequest('p', 'GET', 'https://api.test/p') }], [], send, { iterations: 4 });
    expect(r.results.map((x) => x.iteration)).toEqual([1, 2, 3, 4]);
    let n = 0;
    const c = await runIterations([items[0]], [{ user: 'u', password: '' }], send, { iterations: 5, isCancelled: () => n++ >= 2 });
    expect(c.cancelled).toBe(true);
    expect(c.results.length).toBeLessThan(5);
  });

  it('data row overrides base variables; a single run can share the session capture store', async () => {
    const urls: string[] = [];
    const send: Sender = async (b) => { urls.push(b.url); return resp(200, '{"token":"tk"}'); };
    const shared = {};
    await runIterations([items[0]], [{ user: 'base', password: '' }], send, { rows: [{ user: 'row' }], sharedCaptured: shared });
    expect(urls).toEqual(['https://api.test/login/row']);
    expect(shared).toEqual({ tok: 'tk' });
  });
});

describe('HTML report', () => {
  it('is static, escaped and summarises iterations', () => {
    const html = htmlReport({
      results: [
        { iteration: 1, label: '<img src=x onerror=alert(1)>', file: 'a', method: 'GET', url: 'https://h/?q=<b>', status: 200, expected: '2xx', passed: true, timeMs: 12 },
        { iteration: 2, label: 'b', file: 'b', method: 'POST', url: 'https://h/b', status: 500, expected: '201', passed: false, timeMs: 40, message: 'expected "201"', warning: 'TLS OFF', assertions: [{ label: 'json $.a equals', passed: false, expected: '1', received: '<masked>' }] },
      ],
      passed: 1, failed: 1, skipped: 0, totalMs: 1234, cancelled: false, iterations: 2, parallel: 2, dataFile: 'users&co.csv',
    }, { title: 'Shop "API"', environment: 'dev', generatedAt: 'now', tool: 'test' });
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain("default-src 'none'; style-src 'unsafe-inline'");
    expect(html).toContain('2 iterations &middot; 2 in parallel &middot; data users&amp;co.csv');
    expect(html).toContain('<th>#</th>');
    expect(html).toContain('&lt;masked&gt;');
    expect(html).toContain('Shop &quot;API&quot;');
    expect(html).toMatch(/<b>12 ms<\/b>p50/);
    expect(html).toMatch(/<b>40 ms<\/b>p95/);
  });
});

describe('{{$iteration}} in data runs', () => {
  it('is the data-row number (1-based) with rows, the iteration number without; a column named $iteration wins', async () => {
    const { DYNAMIC_VARS } = await import('../src/model/variables');
    const urls: string[] = [];
    const send: Sender = async (b) => { urls.push(new URL(b.url).pathname); return resp(200); };
    const item: RunItem = { file: 'a.json', label: 'a', request: { ...newRequest('a'), url: 'http://127.0.0.1/{{user}}/{{$iteration}}' } };
    await runIterations([item], [DYNAMIC_VARS], send, { rows: [{ user: 'a' }, { user: 'b' }], iterations: 3 });
    expect(urls).toEqual(['/a/1', '/b/2', '/a/1']);
    urls.length = 0;
    await runIterations([{ ...item, request: { ...item.request!, url: 'http://127.0.0.1/x/{{$iteration}}' } }], [DYNAMIC_VARS], send, { iterations: 2 });
    expect(urls).toEqual(['/x/1', '/x/2']);
    urls.length = 0;
    await runIterations([item], [DYNAMIC_VARS], send, { rows: [{ user: 'a', $iteration: 'own' }] });
    expect(urls).toEqual(['/a/own']);
  });
});
