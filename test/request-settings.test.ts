import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { sendRequest } from '../src/http/send';
import { newRequest, parseRequest, parseSettings, serializeRequest, FormatError } from '../src/model/schema';
import { executeRequest, TLS_OFF_WARNING } from '../src/auth/execute';
import { TokenCache } from '../src/auth/oauth2';
import { Redactor } from '../src/security/redact';
import { runCollection } from '../src/runner/runner';
import { resultRow, tlsBanner } from '../src/ui/runnerView';

const closers: (() => void)[] = [];
afterAll(() => closers.forEach((c) => c()));

function listen(s: http.Server | https.Server, scheme: string): Promise<string> {
  closers.push(() => s.close());
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r(`${scheme}://127.0.0.1:${(s.address() as AddressInfo).port}`)));
}

let tlsBase = '';
let httpBase = '';
beforeAll(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const tls = https.createServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) }, (_q, res) => res.end('secure-ok'));
  tlsBase = await listen(tls, 'https');
  const plain = http.createServer((req, res) => {
    const m = /^\/r(\d+)$/.exec(req.url ?? '');
    if (m && Number(m[1]) > 0) { res.writeHead(302, { location: `/r${Number(m[1]) - 1}` }); res.end(); return; }
    if (req.url === '/slow') { setTimeout(() => res.end('late'), 2000); return; }
    res.end('final');
  });
  httpBase = await listen(plain, 'http');
});

const ctx = () => ({ cache: new TokenCache(), redactor: new Redactor() });

describe('settings schema', () => {
  it('is additive: absent or default settings are not written', () => {
    const r = newRequest('x');
    expect(serializeRequest(r)).not.toContain('settings');
    r.settings = { verifySsl: true, followRedirects: true, maxRedirects: 10 } as never;
    expect(serializeRequest(r)).not.toContain('settings');
  });
  it('round-trips non-default values in a stable order', () => {
    const r = newRequest('x');
    r.settings = { timeoutMs: 500, maxRedirects: 3, followRedirects: false, verifySsl: false };
    const text = serializeRequest(r);
    expect(text).toContain('"settings": {\n    "verifySsl": false,\n    "followRedirects": false,\n    "maxRedirects": 3,\n    "timeoutMs": 500\n  }');
    expect(parseRequest(text).settings).toEqual({ verifySsl: false, followRedirects: false, maxRedirects: 3, timeoutMs: 500 });
  });
  it('rejects invalid values', () => {
    expect(() => parseSettings({ verifySsl: 'no' })).toThrow(FormatError);
    expect(() => parseSettings({ maxRedirects: 51 })).toThrow(/0 to 50/);
    expect(() => parseSettings({ maxRedirects: 1.5 })).toThrow(FormatError);
    expect(() => parseSettings({ timeoutMs: 0 })).toThrow(/timeoutMs/);
    expect(() => parseSettings([])).toThrow(FormatError);
    expect(parseSettings({})).toBeUndefined();
  });
});

describe('TLS verification', () => {
  it('is ON by default: a self-signed certificate is refused', async () => {
    const r = await sendRequest({ method: 'GET', url: tlsBase, headers: [], missingVars: [] });
    expect(r.status).toBe(0);
    expect(r.error).toMatch(/TLS\/certificate check failed/);
  });
  it('verifySsl false sends to the self-signed server and returns a loud warning', async () => {
    const req = newRequest('t', 'GET', tlsBase);
    req.settings = { verifySsl: false };
    const x = await executeRequest(req, [], sendRequest, ctx());
    expect(x.response.status).toBe(200);
    expect(x.response.body).toBe('secure-ok');
    expect(x.tlsWarning).toBe(TLS_OFF_WARNING);
  });
  it('turning it off for one request does not affect the next one', async () => {
    const r = await sendRequest({ method: 'GET', url: tlsBase, headers: [], missingVars: [] });
    expect(r.error).toMatch(/TLS/);
  });
  it('no warning when verification is on', async () => {
    const x = await executeRequest(newRequest('t', 'GET', httpBase), [], sendRequest, ctx());
    expect(x.tlsWarning).toBeUndefined();
  });
  it('runner shows the warning on the row and as a run banner, even when the request passed', async () => {
    const req = newRequest('t', 'GET', tlsBase);
    req.settings = { verifySsl: false };
    const s = await runCollection([{ file: 'a.json', label: 'a', request: req }], [], sendRequest);
    expect(s.results[0].passed).toBe(true);
    expect(s.results[0].warning).toBe(TLS_OFF_WARNING);
    expect(resultRow(s.results[0], 0)).toContain('TLS certificate verification is OFF');
    expect(tlsBanner({ title: 'x', env: undefined, total: 1, results: s.results })).toContain('OFF for 1 request');
  });
});

describe('redirects and timeout', () => {
  it('followRedirects false returns the 3xx', async () => {
    const req = newRequest('t', 'GET', httpBase + '/r2');
    req.settings = { followRedirects: false };
    const x = await executeRequest(req, [], sendRequest, ctx());
    expect(x.response.status).toBe(302);
  });
  it('maxRedirects limits the hops', async () => {
    const req = newRequest('t', 'GET', httpBase + '/r3');
    req.settings = { maxRedirects: 2 };
    let x = await executeRequest(req, [], sendRequest, ctx());
    expect(x.response.error).toMatch(/Too many redirects \(more than 2/);
    req.settings = { maxRedirects: 3 };
    x = await executeRequest(req, [], sendRequest, ctx());
    expect(x.response.status).toBe(200);
    expect(x.response.body).toBe('final');
  });
  it('per-request timeout overrides the global one', async () => {
    const req = newRequest('t', 'GET', httpBase + '/slow');
    req.settings = { timeoutMs: 150 };
    const x = await executeRequest(req, [], sendRequest, { ...ctx(), timeoutMs: 30000 });
    expect(x.response.error).toMatch(/Timed out after 150 ms/);
  });
});

import { convertPostmanRequest } from '../src/importers/postman';
describe('Postman protocolProfileBehavior import', () => {
  it('maps strictSSL / followRedirects / maxRedirects and warns about TLS off', () => {
    const warnings: string[] = [];
    const req = convertPostmanRequest({ name: 'x', request: { method: 'GET', url: 'https://a.test' }, protocolProfileBehavior: { strictSSL: false, followRedirects: false, maxRedirects: 4 } }, { type: 'none' }, (m) => warnings.push(m));
    expect(req.settings).toEqual({ verifySsl: false, followRedirects: false, maxRedirects: 4 });
    expect(warnings.join('\n')).toMatch(/TLS verification OFF/);
  });
  it('no settings when behaviour is default or absent', () => {
    const warnings: string[] = [];
    expect(convertPostmanRequest({ name: 'x', request: { url: 'a' }, protocolProfileBehavior: { strictSSL: true, maxRedirects: 10 } }, { type: 'none' }, (m) => warnings.push(m)).settings).toBeUndefined();
    expect(convertPostmanRequest({ name: 'x', request: { url: 'a' } }, { type: 'none' }, (m) => warnings.push(m)).settings).toBeUndefined();
    expect(warnings).toEqual([]);
  });
});
