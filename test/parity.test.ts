/**
 * Shared golden cases (test/fixtures/parity/*.json) also consumed by the Go CLI.
 * Both implementations must produce identical results.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateExpect } from '../src/assert/evaluate';
import { buildTokenRequest } from '../src/auth/oauth2';
import { normalizeRequest, OAuth2Auth, parseExpect, serializeOAuth2 } from '../src/model/schema';
import { runCollection } from '../src/runner/runner';
import { ResponseData, Sender } from '../src/http/send';

const dir = path.join(__dirname, 'fixtures', 'parity');
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));

interface ACase {
  name: string;
  response: { status: number; timeMs: number; headers: [string, string][]; body: string; error?: string };
  expect: unknown;
  passed: boolean;
  checks: unknown[];
}

const assertions = load('assertions.json') as { vars: Record<string, string>; cases: ACase[]; invalid: { expect: unknown; error: string }[] };
const oauth = load('oauth2-token.json');

describe('parity: assertions.json', () => {
  it.each(assertions.cases.map((c) => [c.name, c] as const))('evaluates "%s" exactly like the golden', (_n, c) => {
    const e = parseExpect(c.expect);
    const r = evaluateExpect(e, { status: c.response.status, headers: c.response.headers, bodyText: c.response.body, timeMs: c.response.timeMs, error: c.response.error }, [assertions.vars]);
    expect(r.checks).toEqual(c.checks);
    expect(r.passed).toBe(c.passed);
  });

  it.each(assertions.cases.map((c) => [c.name, c] as const))('runner verdict for "%s" matches the golden', async (_n, c) => {
    const req = normalizeRequest({ kind: 'request', name: 'p', method: 'GET', url: 'http://localhost/x', expect: c.expect });
    const send: Sender = async () => ({
      ok: !c.response.error, status: c.response.status, statusText: '', timeMs: c.response.timeMs, sizeBytes: c.response.body.length,
      headers: c.response.headers, contentType: '', body: c.response.body, binary: false, truncated: false, error: c.response.error,
    } as ResponseData);
    const s = await runCollection([{ file: 'p', label: 'p', request: req }], [assertions.vars], send);
    expect(s.results[0].passed).toBe(c.passed);
    expect(s.results[0].assertions).toEqual(c.checks.length ? c.checks : undefined);
  });

  it.each(assertions.invalid.map((c) => [c.error, c] as const))('rejects invalid expect: %s', (msg, c) => {
    expect(() => parseExpect(c.expect)).toThrow(msg);
  });
});

describe('parity: oauth2-token.json', () => {
  it.each((oauth.cases as { name: string; auth: unknown; token: Record<string, unknown> }[]).map((c) => [c.name, c] as const))('token request "%s" matches the golden', (_n, c) => {
    const req = normalizeRequest({ kind: 'request', name: 'o', method: 'GET', url: 'https://api.example.com', auth: c.auth });
    const t = buildTokenRequest(req.auth as OAuth2Auth, [oauth.vars]);
    expect(t.missingVars).toEqual(c.token.missingVars);
    if (!(c.token.missingVars as string[]).length) {
      expect({ method: t.method, url: t.url, headers: t.headers, body: t.body }).toEqual({ method: c.token.method, url: c.token.url, headers: c.token.headers, body: c.token.body });
    }
  });

  it('serializes in the contract key order', () => {
    const parsed = JSON.parse(oauth.serialized);
    const req = normalizeRequest({ kind: 'request', name: 'o', method: 'GET', url: 'x', auth: parsed });
    expect(JSON.stringify(serializeOAuth2(req.auth as OAuth2Auth), null, 2)).toBe(oauth.serialized);
  });

  it.each((oauth.invalid as { auth: unknown; error: string }[]).map((c) => [c.error, c] as const))('rejects invalid auth: %s', (msg, c) => {
    expect(() => normalizeRequest({ kind: 'request', name: 'o', method: 'GET', url: 'x', auth: c.auth })).toThrow(msg);
  });
});
