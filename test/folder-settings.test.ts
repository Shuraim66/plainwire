import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { applyInherited, folderChain, inheritedSummary, parseFolderSettings, resolveInherited, FOLDER_FILE } from '../src/model/folderSettings';
import { parseRequest, serializeRequest } from '../src/model/schema';
import { scanFolder, flattenRequests } from '../src/model/store';
import { PlainwireTools } from '../src/mcp/tools';
import { httpRequest, loadWebview } from './helpers/webview';
import type { Sender } from '../src/http/send';

const mk = (o: Record<string, unknown> = {}) => parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'r', method: 'GET', url: 'http://localhost/x', headers: [], body: { type: 'none' }, auth: { type: 'none' }, ...o }));
const w = (p: string, o: unknown) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof o === 'string' ? o : JSON.stringify(o)); };

function ws() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-fold-'));
  const api = path.join(root, 'plainwire');
  w(path.join(api, FOLDER_FILE), { kind: 'folder', version: 1, headers: [{ name: 'X-Tenant', value: '{{tenant}}' }, { name: 'X-Root', value: 'r' }], auth: { type: 'bearer', token: '{{rootToken}}' } });
  w(path.join(api, 'users', FOLDER_FILE), { kind: 'folder', version: 1, headers: [{ name: 'x-root', value: 'users' }, { name: 'X-Off', value: '1', enabled: false }], auth: { type: 'basic', username: 'u', password: '{{pw}}' } });
  w(path.join(api, 'users', 'deep', FOLDER_FILE), { kind: 'folder', version: 1, auth: { type: 'inherit' } });
  w(path.join(api, 'users', 'deep', 'get.json'), serializeRequest(mk({ name: 'get', auth: { type: 'inherit' }, headers: [{ name: 'X-Tenant', value: 'mine', enabled: false }] })));
  w(path.join(api, 'top.json'), serializeRequest(mk({ name: 'top', auth: { type: 'inherit' } })));
  return { root, api };
}

describe('folder settings', () => {
  it('parses and validates _folder.json', () => {
    expect(parseFolderSettings('{"kind":"folder","headers":[{"name":"A","value":1}]}').headers).toEqual([{ name: 'A', value: '1' }]);
    expect(() => parseFolderSettings('{"kind":"request"}')).toThrow(/kind/);
    expect(() => parseFolderSettings('{"kind":"folder","auth":{"type":"magic"}}')).toThrow(/auth type/);
    expect(() => parseFolderSettings('{"kind":"folder","headers":{}}')).toThrow(/array/);
  });
  it('chain: outer first; headers override by name (any case); request header wins even disabled; auth from closest folder, inherit passes up', () => {
    const { api } = ws();
    const file = path.join(api, 'users', 'deep', 'get.json');
    const chain = folderChain(api, file);
    expect(chain.map((c) => c.rel)).toEqual(['', 'users', 'users/deep']);
    const r = resolveInherited(parseRequest(fs.readFileSync(file, 'utf8')), file, api);
    expect(r.headers).toEqual([{ name: 'x-root', value: 'users' }, { name: 'X-Tenant', value: 'mine', enabled: false }]);
    expect(r.auth).toEqual({ type: 'basic', username: 'u', password: '{{pw}}' });
    const top = resolveInherited(parseRequest(fs.readFileSync(path.join(api, 'top.json'), 'utf8')), path.join(api, 'top.json'), api);
    expect(top.auth).toEqual({ type: 'bearer', token: '{{rootToken}}' });
    expect(top.headers.map((h) => h.name)).toEqual(['X-Tenant', 'X-Root']);
    // Requests with their own auth keep it.
    expect(applyInherited(mk({ auth: { type: 'bearer', token: 'own' } }), chain).auth).toEqual({ type: 'bearer', token: 'own' });
    // inherit with no folder auth: none.
    expect(applyInherited(mk({ auth: { type: 'inherit' } }), []).auth).toEqual({ type: 'none' });
    expect(inheritedSummary(mk(), chain)).toEqual({ headers: [{ name: 'X-Tenant', from: '/' }, { name: 'x-root', from: 'users' }], auth: { type: 'basic', from: 'users' } });
  });
  it('is ignored by the tree scanner, never read outside the requests folder, and errors name the file', () => {
    const { root, api } = ws();
    expect(flattenRequests(scanFolder(api)).map((n) => n.name).sort()).toEqual(['get', 'top']);
    w(path.join(root, FOLDER_FILE), { kind: 'folder', headers: [{ name: 'X-Outside', value: '1' }] });
    expect(folderChain(api, path.join(api, 'top.json')).flatMap((c) => c.headers.map((h) => h.name))).not.toContain('X-Outside');
    expect(folderChain(api, path.join(root, 'x.json'))).toEqual([]);
    w(path.join(api, 'users', FOLDER_FILE), '{bad');
    expect(() => folderChain(api, path.join(api, 'users', 'deep', 'get.json'))).toThrow(/users\/_folder\.json: invalid JSON/);
  });
  it('round-trips auth "inherit" in request files', () => {
    expect(JSON.parse(serializeRequest(mk({ auth: { type: 'inherit' } }))).auth).toEqual({ type: 'inherit' });
  });
  it('MCP sends inherited headers and auth, and masks the inherited secret', async () => {
    const { root, api } = ws();
    w(path.join(root, '.env'), 'rootToken=root-SECRET-token\ntenant=acme\n');
    const sent: [string, string][][] = [];
    const s: Sender = async (b) => { sent.push(b.headers); return { ok: true, status: 200, statusText: 'OK', timeMs: 1, sizeBytes: 2, headers: [], contentType: 'application/json', body: JSON.stringify(b.headers), binary: false, truncated: false }; };
    const out = await new PlainwireTools({ root, apiDir: api, send: s }).call('run_request', { path: 'top.json' });
    expect(sent[0]).toContainEqual(['Authorization', 'Bearer root-SECRET-token']);
    expect(sent[0]).toContainEqual(['X-Tenant', 'acme']);
    expect(out.text).not.toContain('root-SECRET-token');
  });
});

describe('editor: inherit', () => {
  it('Auth "Inherit" shows the folder auth; Headers tab lists inherited names', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ auth: { type: 'inherit' }, headers: [{ name: 'x-root', value: 'mine' }] }), file: 'a.json', inherited: { headers: [{ name: 'X-Tenant', from: '/' }, { name: 'X-Root', from: 'users' }], auth: { type: 'bearer', from: 'users' } } });
    const tab = (id: string) => ([...h.document.querySelectorAll('.subtabs .st')].find((b) => b.getAttribute('data-tab') === id) as unknown as { click(): void });
    tab('auth').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.document.querySelector('.inherit-auth')?.textContent).toBe('Uses bearer auth from users/_folder.json.');
    tab('headers').click();
    await new Promise((r) => setTimeout(r, 0));
    const rows = [...h.document.querySelectorAll('.inherited-headers tr')].map((r) => r.textContent);
    expect(rows).toEqual(['X-Tenantrequests folder']);
    await h.close();
  });
});
