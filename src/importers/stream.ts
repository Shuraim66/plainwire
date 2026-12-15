/**
 * Importers: map WebSocket / SSE requests found in HTTP collections.
 *
 * Postman v2.1 collection exports and Thunder Client data contain no WebSocket
 * request type (Postman keeps WebSocket requests out of collection exports;
 * Thunder Client has none). What can appear is an HTTP item whose URL is
 * ws:// or wss://, or a GET that asks for text/event-stream. Those are mapped
 * and reported; everything else stays HTTP.
 */
import { ApiRequest } from '../model/schema';

const TOKEN_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export function mapStreamingRequest(req: ApiRequest, source: string, warn: (m: string) => void): ApiRequest {
  const name = req.name;
  if (/^wss?:\/\//i.test(req.url.trim())) {
    const notes: string[] = [];
    if (req.method !== 'GET') notes.push(`method ${req.method} ignored`);
    req.method = 'GET';
    req.protocol = 'websocket';
    if (!['none', 'text', 'json'].includes(req.body.type)) {
      notes.push(`${req.body.type} body dropped (a WebSocket message draft is text or JSON)`);
      req.body = { type: 'none' };
    }
    const sp = req.headers.findIndex((h) => h.name.trim().toLowerCase() === 'sec-websocket-protocol');
    if (sp >= 0) {
      const list = req.headers[sp].value.split(',').map((x) => x.trim()).filter(Boolean);
      if (list.every((x) => TOKEN_RE.test(x)) && new Set(list).size === list.length) {
        req.headers.splice(sp, 1);
        if (list.length) req.websocket = { subprotocols: list };
        notes.push('Sec-WebSocket-Protocol header moved to subprotocols');
      }
    }
    if (req.expect) {
      delete req.expect;
      notes.push('test assertions dropped (not run for WebSocket requests yet)');
    }
    if (req.settings) {
      const { verifySsl, timeoutMs } = req.settings;
      req.settings = {};
      if (verifySsl === false) req.settings.verifySsl = false;
      if (timeoutMs !== undefined) req.settings.timeoutMs = timeoutMs;
      if (!Object.keys(req.settings).length) delete req.settings;
    }
    warn(`"${name}": ${source} item with a ws:// or wss:// URL imported as a WebSocket request${notes.length ? ` (${notes.join('; ')})` : ''}.`);
    return req;
  }
  const accept = req.headers.find((h) => h.enabled !== false && h.name.trim().toLowerCase() === 'accept');
  if (req.method === 'GET' && accept && /^\s*text\/event-stream\s*$/i.test(accept.value) && req.body.type === 'none') {
    req.protocol = 'sse';
    if (req.expect) delete req.expect;
    warn(`"${name}": GET with Accept: text/event-stream imported as an SSE (Server-Sent Events) request.`);
  }
  return req;
}
