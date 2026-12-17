// MCP fresh-token masking: a token the server mints (login / refresh / a JWT in
// a stream message) is unknown to the value Redactor, so MCP results mask it by
// shape (JWTs, token-named JSON / form fields). The request panel is unchanged.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { WebSocketServer } from 'ws';
import { parseArgs } from '../src/mcp/server';
import { PlainwireTools } from '../src/mcp/tools';
import { isTokenKey, maskTokenShapes, maskTokenText, Redactor } from '../src/security/redact';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
// Planted JWT, never registered with any redactor.
const JWT = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u-1', name: 'Ada', iat: 1766000000 })}.Zm9vYmFyYmF6cXV4c2lnbmF0dXJlMTIzNDU2`;
const REFRESH = 'rt-FRESH-PLANTED-5e4d3c2b1a';
const OPAQUE = 'at-FRESH-PLANTED-0a9b8c7d6e';

let srv: http.Server;
let wss: WebSocketServer;
let root = '';

beforeAll(async () => {
  srv = http.createServer((q, s) => {
    if (q.url === '/form') { s.writeHead(200, { 'content-type': 'application/x-www-form-urlencoded' }); s.end(`access_token=${OPAQUE}&token_type=bearer&expires_in=3600`); return; }
    s.writeHead(200, { 'content-type': 'application/json' });
    s.end(JSON.stringify({ access_token: JWT, refresh_token: REFRESH, token_type: 'Bearer', expires_in: 3600, user: { id: 7, name: 'Ada', apiKey: OPAQUE }, note: `issued ${JWT}` }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  wss.on('connection', (ws) => { ws.send(JSON.stringify({ event: 'session', token: JWT, sessionToken: OPAQUE })); ws.send(`plain ${JWT}`); });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-fresh-'));
  const api = path.join(root, 'plainwire');
  fs.mkdirSync(api, { recursive: true });
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const rq = (over: Record<string, unknown>) => JSON.stringify({ kind: 'request', version: 1, name: 'x', method: 'GET', url: '', params: [], headers: [], body: { type: 'none' }, auth: { type: 'none' }, ...over });
  fs.writeFileSync(path.join(api, 'login.json'), rq({ name: 'login', method: 'POST', url: `${base}/login` }));
  fs.writeFileSync(path.join(api, 'form.json'), rq({ name: 'form', url: `${base}/form` }));
  fs.writeFileSync(path.join(api, 'ws.json'), rq({ name: 'ws', protocol: 'websocket', url: `ws://127.0.0.1:${(wss.address() as { port: number }).port}` }));
});
afterAll(() => { srv.close(); wss.close(); fs.rmSync(root, { recursive: true, force: true }); });

const tools = () => new PlainwireTools({ ...parseArgs(['--workspace', root]), timeoutMs: 3000 });
const noFresh = (t: string) => { for (const s of [JWT, REFRESH, OPAQUE]) expect(t).not.toContain(s); };

describe('fresh-token masking (pure)', () => {
  it('key shapes: token fields masked, descriptive fields kept', () => {
    for (const k of ['access_token', 'refreshToken', 'id_token', 'token', 'client_secret', 'password', 'apiKey', 'api-key', 'Authorization', 'sessionToken', 'private_key']) expect(isTokenKey(k), k).toBe(true);
    for (const k of ['token_type', 'tokenUrl', 'expires_in', 'sessionId', 'id', 'name', 'path', 'nextCursor', 'scope']) expect(isTokenKey(k), k).toBe(false);
  });
  it('JWT anywhere, JSON fields in text (escaped or not), form fields', () => {
    expect(maskTokenText(`x ${JWT} y`)).toBe('x <masked> y');
    expect(maskTokenText('{"access_token": "abc123", "token_type": "Bearer"}')).toBe('{"access_token": "<masked>", "token_type": "Bearer"}');
    expect(maskTokenText('a=1&refresh_token=zzz&b=2')).toBe('a=1&refresh_token=<masked>&b=2');
    expect(maskTokenText('{"q": "say \\"hi\\"", "password": "p\\"w"}')).toBe('{"q": "say \\"hi\\"", "password": "<masked>"}');
    const o = maskTokenShapes({ sessionId: 'pws_1', events: [{ text: JWT }], creds: { token: 'abc', n: 3 } });
    expect(o).toEqual({ sessionId: 'pws_1', events: [{ text: '<masked>' }], creds: { token: '<masked>', n: 3 } });
  });
  it('the value Redactor (request panel path) leaves an unregistered JWT as received', () => {
    expect(new Redactor().redact(`{"access_token":"${JWT}"}`)).toContain(JWT);
  });
  it('only the MCP tool output uses shape masking; the request panel does not', () => {
    const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    expect(src('mcp/tools.ts')).toMatch(/maskTokenShapes\(out\)/);
    expect(src('ui/editorPanel.ts')).not.toMatch(/maskToken/);
  });
});

describe('fresh-token masking (MCP end to end)', () => {
  it('run_request: login response with a planted JWT, refresh token and API key is masked; descriptive fields kept', async () => {
    const r = await tools().call('run_request', { path: 'login.json' });
    noFresh(r.text);
    const body = JSON.parse(JSON.parse(r.text).response.body);
    expect(body).toMatchObject({ access_token: '<masked>', refresh_token: '<masked>', token_type: 'Bearer', expires_in: 3600, user: { id: 7, name: 'Ada', apiKey: '<masked>' }, note: 'issued <masked>' });
  });
  it('run_request: form-encoded token response masked', async () => {
    const r = await tools().call('run_request', { path: 'form.json' });
    noFresh(r.text);
    expect(JSON.parse(r.text).response.body).toBe('access_token=<masked>&token_type=bearer&expires_in=3600');
  });
  it('run_collection masks too', async () => {
    const r = await tools().call('run_collection', {});
    noFresh(r.text);
  });
  it('open_stream / stream_read: JWT and token fields in WebSocket messages masked', async () => {
    const t = tools();
    const o = await t.call('open_stream', { path: 'ws.json' });
    noFresh(o.text);
    const id = JSON.parse(o.text).sessionId;
    let all = o.text;
    for (let i = 0; i < 20 && !/plain/.test(all); i++) {
      const r = await t.call('stream_read', { sessionId: id, waitMs: 300, after: 0 });
      noFresh(r.text);
      all = r.text;
    }
    expect(all).toMatch(/plain <masked>/);
    expect(all).toContain('\\"token\\":\\"<masked>\\"');
    noFresh((await t.call('stream_close', { sessionId: id })).text);
  });
});
