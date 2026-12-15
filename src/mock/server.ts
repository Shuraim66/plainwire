/**
 * Local mock HTTP server (node:http). Binds 127.0.0.1 only; serves the
 * configured routes and nothing else (no files, no proxying). Request bodies
 * are read and discarded (capped). CORS is answered only for loopback
 * origins (local front-end dev). Logs method, path, status and route; never
 * headers or bodies.
 */
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { matchRoute, MockRoute, pickResponse } from './routes';

export interface MockServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

export const MAX_MOCK_BODY = 1024 * 1024;
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\])(:\d+)?$/i;
/** Host header must name loopback: blocks DNS-rebinding pages from reading mock responses. */
const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(:\d+)?$/i;

export function startMockServer(routes: MockRoute[], opts: { port?: number; log?: (line: string) => void } = {}): Promise<MockServer> {
  const log = opts.log ?? (() => undefined);
  const server = http.createServer((req, res) => {
    const started = Date.now();
    const method = (req.method ?? 'GET').toUpperCase();
    const path = (req.url ?? '/').split('?')[0];
    const origin = req.headers.origin;
    const cors = typeof origin === 'string' && LOOPBACK_ORIGIN.test(origin);
    const base: Record<string, string> = { 'X-Plainwire-Mock': '1' };
    if (!LOOPBACK_HOST.test(String(req.headers.host ?? ''))) {
      res.writeHead(421, { ...base, 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ error: 'mock: Host header must be localhost, 127.x.x.x or [::1]' }));
      log(`${new Date(started).toLocaleTimeString()} ${method} ${path} -> 421 (non-loopback Host refused)`);
      req.resume();
      return;
    }
    if (cors) Object.assign(base, { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Expose-Headers': '*' });
    let size = 0;
    let tooBig = false;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_MOCK_BODY && !tooBig) {
        tooBig = true;
        res.writeHead(413, { ...base, 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify({ error: 'mock: request body larger than 1 MB' }));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (tooBig) return;
      const done = (status: number, note: string) => log(`${new Date(started).toLocaleTimeString()} ${method} ${path} -> ${status} ${note}`);
      if (method === 'OPTIONS' && cors && req.headers['access-control-request-method']) {
        res.writeHead(204, { ...base, 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS', 'Access-Control-Allow-Headers': String(req.headers['access-control-request-headers'] ?? '*'), 'Access-Control-Max-Age': '600' });
        res.end();
        done(204, '(CORS preflight)');
        return;
      }
      const m = matchRoute(routes, method, path);
      if (!m) {
        res.writeHead(404, { ...base, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'mock: no route for this path', method, path, routes: routes.slice(0, 50).map((r) => `${r.method} ${r.pattern}`) }, null, 2));
        done(404, '(no route)');
        return;
      }
      if ('methods' in m) {
        res.writeHead(405, { ...base, Allow: m.methods.join(', '), 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'mock: method not allowed', allowed: m.methods }));
        done(405, '(method not allowed)');
        return;
      }
      const prefer = req.headers.prefer;
      const r = pickResponse(m.route, Array.isArray(prefer) ? prefer.join(',') : prefer);
      const send = () => {
        if (res.destroyed) return;
        const headers: Record<string, string> = { ...base };
        for (const [k, v] of r.headers) headers[k] = v;
        try {
          res.writeHead(r.status, headers);
        } catch {
          // Invalid header name/value (e.g. CR/LF from a spec example) or status: never crash the host.
          res.writeHead(500, { ...base, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'mock: the configured response has an invalid status or header' }));
          done(500, '(invalid configured response)');
          return;
        }
        res.end(method === 'HEAD' || r.status === 204 || r.status === 304 ? undefined : r.body);
        done(r.status, `(${m.route.source})`);
      };
      if (r.delayMs) setTimeout(send, r.delayMs);
      else send();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => reject(new Error(e.code === 'EADDRINUSE' ? `Port ${opts.port} is already in use.` : e.message)));
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
      });
    });
  });
}
