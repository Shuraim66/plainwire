import { describe, expect, it } from 'vitest';
import { importPostmanCollection } from '../src/importers/postman';
import { importThunderJson } from '../src/importers/thunder';
import { mapStreamingRequest } from '../src/importers/stream';
import { newRequest, serializeRequest, parseRequest } from '../src/model/schema';

const col = (item: unknown[]) => ({
  info: { name: 'S', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  item,
});

describe('importer WebSocket / SSE mapping', () => {
  it('Postman ws:// item becomes a WebSocket request with subprotocols and a warning', () => {
    const res = importPostmanCollection(col([
      { name: 'Live', request: { method: 'POST', url: 'wss://{{host}}/live', header: [{ key: 'Sec-WebSocket-Protocol', value: 'chat, v2' }, { key: 'X-A', value: '1' }], body: { mode: 'urlencoded', urlencoded: [{ key: 'a', value: 'b' }] } } },
      { name: 'Plain', request: { method: 'GET', url: 'https://x.test/a' } },
    ]));
    const [ws, plain] = res.collections[0].requests;
    expect(ws.protocol).toBe('websocket');
    expect(ws.method).toBe('GET');
    expect(ws.websocket).toEqual({ subprotocols: ['chat', 'v2'] });
    expect(ws.headers.map((h) => h.name)).toEqual(['X-A']);
    expect(ws.body).toEqual({ type: 'none' });
    expect(plain.protocol ?? 'http').toBe('http');
    const w = res.warnings.join('\n');
    expect(w).toMatch(/"Live".*WebSocket request.*method POST ignored.*body dropped.*subprotocols/);
    // mapped request round-trips through the schema validator
    expect(parseRequest(serializeRequest(ws)).protocol).toBe('websocket');
  });

  it('Postman GET with Accept: text/event-stream becomes SSE', () => {
    const res = importPostmanCollection(col([
      { name: 'Feed', request: { method: 'GET', url: 'https://x.test/events', header: [{ key: 'Accept', value: 'text/event-stream' }] } },
      { name: 'PostFeed', request: { method: 'POST', url: 'https://x.test/events', header: [{ key: 'Accept', value: 'text/event-stream' }] } },
    ]));
    const [sse, post] = res.collections[0].requests;
    expect(sse.protocol).toBe('sse');
    expect(post.protocol ?? 'http').toBe('http');
    expect(res.warnings.join('\n')).toMatch(/"Feed".*SSE/);
    expect(parseRequest(serializeRequest(sse)).protocol).toBe('sse');
  });

  it('Thunder ws:// request maps to WebSocket', () => {
    const res = importThunderJson({
      client: 'Thunder Client', collectionName: 'T', dateExported: '2024-01-01', version: '1.2', folders: [],
      requests: [{ _id: '1', colId: 'c', containerId: '', name: 'Sock', url: 'ws://localhost:9/s', method: 'GET', sortNum: 1, headers: [], params: [], tests: [] }],
    });
    const r = res.collections[0].requests[0];
    expect(r.protocol).toBe('websocket');
    expect(res.warnings.join('\n')).toMatch(/"Sock": Thunder Client item with a ws:\/\/ or wss:\/\/ URL/);
  });

  it('invalid subprotocol header stays a header; disabled Accept does not trigger SSE', () => {
    const warns: string[] = [];
    const a = newRequest('a', 'GET', 'ws://h/x');
    a.headers = [{ name: 'Sec-WebSocket-Protocol', value: 'bad token' }];
    expect(mapStreamingRequest(a, 'T', (m) => warns.push(m)).headers).toHaveLength(1);
    const b = newRequest('b', 'GET', 'https://h/x');
    b.headers = [{ name: 'Accept', value: 'text/event-stream', enabled: false }];
    expect(mapStreamingRequest(b, 'T', (m) => warns.push(m)).protocol).toBeUndefined();
    expect(warns).toHaveLength(1);
  });
});
