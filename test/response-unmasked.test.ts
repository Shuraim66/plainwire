import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { executeRequest } from '../src/auth/execute';
import { TokenCache } from '../src/auth/oauth2';
import { Redactor } from '../src/security/redact';
import { parseRequest } from '../src/model/schema';
import type { Sender } from '../src/http/send';

// The user's own response panel shows what the server sent. Masking stays on
// everything that leaves the panel: MCP results, reports, logs, Activity, snippets.
const SECRET = 'tok-PLANTED-5e4d3c2b1a';
const req = parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'r', method: 'GET', url: 'http://h/x?key={{api_token}}', headers: [{ name: 'Authorization', value: 'Bearer {{api_token}}' }], body: { type: 'none' }, auth: { type: 'none' } }));
const body = JSON.stringify({ echoed: SECRET });
const send: Sender = async () => ({ ok: true, status: 200, statusText: 'OK', timeMs: 1, sizeBytes: body.length, headers: [['content-type', 'application/json'], ['x-echo', SECRET], ['set-cookie', `sid=${SECRET}; Path=/`]], contentType: 'application/json', body, binary: false, truncated: false });
const maps = [{ api_token: SECRET }];
// Callers (editor, MCP, runner) register secret values before sending.
const red = () => { const r = new Redactor(); r.add(SECRET); return r; };

describe('response panel is not secret-masked', () => {
  it('keepRaw (response panel): planted secret visible in body, headers, Set-Cookie and URL', async () => {
    const x = await executeRequest(req, maps, send, { cache: new TokenCache(), redactor: red(), keepRaw: true });
    expect(x.rawResponse?.body).toBe(body);
    expect(x.rawResponse?.headers).toContainEqual(['x-echo', SECRET]);
    expect(x.rawResponse?.headers).toContainEqual(['set-cookie', `sid=${SECRET}; Path=/`]);
    expect(x.rawUrl).toContain(SECRET);
    // The masked copy is still there for logs/Activity.
    expect(x.response.body).not.toContain(SECRET);
    expect(x.url).not.toContain(SECRET);
  });
  it('without keepRaw (MCP, runner, reports, CLI): nothing unmasked anywhere in the result', async () => {
    const x = await executeRequest(req, maps, send, { cache: new TokenCache(), redactor: red() });
    expect(x.rawResponse).toBeUndefined();
    expect(JSON.stringify(x)).not.toContain(SECRET);
    expect(JSON.stringify(x)).toContain('<masked>');
  });
  it('only the editor send path asks for the raw response', () => {
    const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', 'src', p), 'utf8');
    const ed = src('ui/editorPanel.ts');
    expect(ed.match(/keepRaw: true/g)?.length).toBe(1);
    expect(ed).toMatch(/response: x\.rawResponse \?\? x\.response/);
    // Activity log keeps the masked URL.
    expect(ed).toMatch(/activityLog\?\.add\(\{[^}]*url: sessionRedactor\.redact\(x\.url\)/);
    for (const p of ['mcp/tools.ts', 'mcp/streams.ts', 'runner/runner.ts', 'runner/htmlReport.ts']) expect(src(p)).not.toMatch(/keepRaw|rawResponse/);
  });
});

describe('stream timeline unmasking stays in the user panel', () => {
  it('only the editor panel turns on unmaskIncoming; MCP stream sessions never do', () => {
    const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', 'src', p), 'utf8');
    const ed = src('ui/editorPanel.ts');
    expect(ed).toMatch(/const OWN_PANEL: StreamDisplay = \{ unmaskIncoming: true \}/);
    expect(ed.match(/OWN_PANEL\)/g)?.length).toBe(5); // ws, sse, socket.io, grpc, graphql-ws
    for (const p of ['mcp/tools.ts', 'mcp/streams.ts', 'runner/runner.ts', 'runner/htmlReport.ts']) expect(src(p)).not.toMatch(/unmaskIncoming|OWN_PANEL|typedMessageMask/);
  });
});
