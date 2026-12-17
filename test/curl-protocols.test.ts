// Copy as cURL per protocol (Window 1 item 4).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => ({}));
import { toCurl } from '../src/curl';
import { newRequest, ApiRequest } from '../src/model/schema';
import { requestContextValue } from '../src/ui/tree';
import { httpRequest, loadWebview } from './helpers/webview';

/* eslint-disable @typescript-eslint/no-explicit-any */
const base = (over: Partial<ApiRequest> = {}): ApiRequest => ({ ...newRequest('r', 'POST', 'https://api.example.com/graphql'), ...over } as ApiRequest);

describe('toCurl per protocol', () => {
  it('GraphQL: POST with JSON {"query","variables"}, Content-Type, auth kept as an unresolved {{var}}', () => {
    const r = base({ body: { type: 'graphql', content: 'query U($id: ID!) { user(id: $id) { name } }', variables: '{"id": "42"}' } as any, auth: { type: 'bearer', token: '{{TOKEN}}' } as any });
    const out = toCurl(r);
    expect(out).toContain("-X POST --url 'https://api.example.com/graphql'");
    expect(out).toContain("-H 'Content-Type: application/json'");
    expect(out).toContain("-H 'Authorization: Bearer {{TOKEN}}'");
    expect(out).toContain(`--data-raw '{"query":"query U($id: ID!) { user(id: $id) { name } }","variables":{"id":"42"}}'`);
  });
  it('GraphQL without variables sends just {"query"}', () => {
    expect(toCurl(base({ body: { type: 'graphql', content: '{ a }' } as any }))).toContain(`--data-raw '{"query":"{ a }"}'`);
  });
  it('GraphQL secrets: an env-resolved token never appears when maps are not passed (same rule as HTTP)', () => {
    const r = base({ body: { type: 'graphql', content: '{ a }' } as any, headers: [{ name: 'X-Api-Key', value: '{{API_KEY}}', enabled: true }] as any });
    expect(toCurl(r)).toContain("X-Api-Key: {{API_KEY}}");
  });
  it('SSE keeps curl -N (no buffering)', () => {
    expect(toCurl(base({ method: 'GET', url: 'https://x/events', protocol: 'sse' } as any))).toMatch(/^curl -N /);
  });
  it.each(['websocket', 'socketio', 'grpc'])('%s has no cURL form (explicit error, nothing copied)', (protocol) => {
    expect(() => toCurl(base({ protocol } as any))).toThrow(/not available/);
  });
  it('HTTP unchanged', () => {
    expect(toCurl(base({ method: 'GET', url: 'https://x/items', body: { type: 'none' } as any }))).toBe("curl --url 'https://x/items'");
  });
});

describe('where Load Test is offered', () => {
  it.each([
    ['http', true], ['graphql', true], ['websocket', true], ['sse', false], ['socketio', false], ['grpc', false],
  ])('editor actions, %s: Load Test shown = %s', async (protocol, shown) => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ protocol, ...(protocol === 'grpc' ? { grpc: { service: '', method: '' } } : {}) }), file: 'a.json' });
    const labels = Array.from(h.document.querySelectorAll('.actionbar .act, .more-menu .more-item') as ArrayLike<any>).map((b) => b.textContent);
    expect(labels.includes('Load Test')).toBe(shown);
    await h.close();
  });
  it('tree menu: Load Test for HTTP and WebSocket requests and folders', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const items = pkg.contributes.menus['view/item/context'] as { command: string; when: string }[];
    const w = items.filter((i) => i.command === 'plainwire.loadTest').map((i) => i.when).find((x) => /viewItem =~/.test(x))!;
    const r = new RegExp(w.match(/viewItem =~ \/(.*)\/$/)![1]);
    expect(['request', 'request.ws', 'request.sse', 'request.sio', 'request.grpc'].map((v) => r.test(v))).toEqual([true, true, false, false, false]);
  });
});

describe('where Copy as cURL is offered', () => {
  it('tree context value per protocol', () => {
    expect(['GET', 'POST', 'SSE', 'WS', 'SIO', 'GRPC'].map(requestContextValue)).toEqual(['request', 'request', 'request.sse', 'request.ws', 'request.sio', 'request.grpc']);
  });
  it('tree menu: cURL / snippet only for request and request.sse; Send for every request', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const items = pkg.contributes.menus['view/item/context'] as { command: string; when: string }[];
    const re = (cmd: string) => { const w = items.find((i) => i.command === cmd)!.when; const m = w.match(/viewItem =~ \/(.*)\/$/)!; return new RegExp(m[1]); };
    for (const cmd of ['plainwire.copyAsCurl', 'plainwire.copyAsSnippet']) {
      const r = re(cmd);
      expect(['request', 'request.sse', 'request.ws', 'request.sio', 'request.grpc'].map((v) => r.test(v)), cmd).toEqual([true, true, false, false, false]);
    }
    const send = re('plainwire.sendRequest');
    expect(['request', 'request.sse', 'request.ws', 'request.sio', 'request.grpc'].every((v) => send.test(v))).toBe(true);
  });
  it.each([
    ['http', true], ['graphql', true], ['sse', true], ['websocket', false], ['socketio', false], ['grpc', false],
  ])('editor row 2 and overflow menu, %s: Copy as cURL shown = %s', async (protocol, shown) => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ protocol, ...(protocol === 'grpc' ? { grpc: { service: '', method: '' } } : {}) }), file: 'a.json' });
    const labels = Array.from(h.document.querySelectorAll('.actionbar .act, .more-menu .more-item') as ArrayLike<any>).map((b) => b.textContent);
    expect(labels.includes('Copy as cURL')).toBe(shown);
    expect(labels.includes('Snippets')).toBe(shown);
    await h.close();
  });
});
