import { describe, it, expect } from 'vitest';
import { executeRequest } from '../src/auth/execute';
import { TokenCache } from '../src/auth/oauth2';
import { Redactor } from '../src/security/redact';
import { parseRequest, serializeRequest } from '../src/model/schema';
import type { Sender } from '../src/http/send';

const mk = (scripts: Record<string, string>) => parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'r', method: 'GET', url: 'http://h/{{path}}', headers: [{ name: 'X-K', value: '{{api_token}}' }], body: { type: 'none' }, auth: { type: 'none' }, scripts }));

function fake(body = '{"id":42}') {
  const sent: { url: string; headers: [string, string][] }[] = [];
  const s: Sender = async (b) => { sent.push({ url: b.url, headers: b.headers }); return { ok: true, status: 200, statusText: 'OK', timeMs: 3, sizeBytes: body.length, headers: [['content-type', 'application/json']], contentType: 'application/json', body, binary: false, truncated: false }; };
  return { s, sent };
}

describe('scripts in the send pipeline', () => {
  it('round-trips through the file format', () => {
    const r = mk({ pre: 'a', post: 'b' });
    expect(r.scripts).toEqual({ pre: 'a', post: 'b' });
    expect(JSON.parse(serializeRequest(r)).scripts).toEqual({ pre: 'a', post: 'b' });
    expect(() => mk({ pre: 5 as unknown as string })).toThrow(/scripts.pre/);
  });
  it('pre sets a var used by the request; post tests become checks and capture into the session store', async () => {
    const { s, sent } = fake();
    const captured: Record<string, string> = {};
    const res = await executeRequest(mk({ pre: `pw.variables.set('path', 'items')`, post: `pw.test('id', () => pw.expect(pw.response.json().id).to.equal(42)); pw.variables.set('itemId', pw.response.json().id)` }), [captured, { api_token: 'tok-SECRET-1' }], s, { cache: new TokenCache(), redactor: new Redactor(), captured });
    expect(sent[0].url).toBe('http://h/items');
    expect(res.expect.checks.find((c) => c.label.includes('test: id'))?.passed).toBe(true);
    expect(res.expect.passed).toBe(true);
    expect(captured).toMatchObject({ path: 'items', itemId: '42' });
  });
  it('pre-script error stops the send (nothing sent) and is reported', async () => {
    const { s, sent } = fake();
    const res = await executeRequest(mk({ pre: `throw new Error('nope')` }), [{ path: 'p', api_token: 'x' }], s, { cache: new TokenCache(), redactor: new Redactor() });
    expect(sent.length).toBe(0);
    expect(res.notSent).toBe(true);
    expect(res.response.error).toMatch(/Pre-request script failed: nope/);
  });
  it('post-script error is a failed check; the response is still returned', async () => {
    const { s } = fake();
    const res = await executeRequest(mk({ post: `null.x` }), [{ path: 'p', api_token: 'x' }], s, { cache: new TokenCache(), redactor: new Redactor() });
    expect(res.response.status).toBe(200);
    expect(res.expect.passed).toBe(false);
    expect(res.expect.checks.at(-1)?.label).toBe('post-request script');
  });
  it('secrets are redacted from script logs, test names and errors', async () => {
    const { s } = fake();
    const res = await executeRequest(mk({ pre: `console.log('t=' + pw.variables.get('api_token')); pw.variables.set('session_key', 'sk-VERYSECRET')`, post: `console.log(pw.variables.get('session_key')); pw.test(pw.variables.get('api_token'), () => { throw new Error(pw.variables.get('api_token')) })` }), [{ path: 'p', api_token: 'tok-SECRET-1' }], s, { cache: new TokenCache(), redactor: new Redactor() });
    const all = JSON.stringify(res);
    expect(all).not.toContain('tok-SECRET-1');
    expect(all).not.toContain('sk-VERYSECRET');
    expect(res.scriptLogs).toEqual(['[pre] t=<masked>', '[post] <masked>']);
  });
});
