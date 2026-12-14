/** Turn an ApiRequest + variables into a concrete HTTP request. Pure. */
import { ApiRequest, KeyValue } from '../model/schema';
import { substitute, VarMap } from '../model/variables';
import { contentTypeFor } from '../model/bodyFormat';

export interface BuiltRequest {
  method: string;
  url: string;
  headers: [string, string][];
  body?: string | URLSearchParams | FormData;
  missingVars: string[];
}

const enabled = (kv: KeyValue) => kv.enabled !== false && kv.name.trim() !== '';

export function buildRequest(req: ApiRequest, maps: VarMap[]): BuiltRequest {
  const missing = new Set<string>();
  const sub = (s: string) => {
    const r = substitute(s, ...maps);
    r.missing.forEach((m) => missing.add(m));
    return r.text;
  };

  let url = sub(req.url.trim());
  if (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'http://' + url;

  const params = req.params.filter(enabled);
  if (params.length) {
    const qs = params.map((p) => `${encodeURIComponent(sub(p.name))}=${encodeURIComponent(sub(p.value))}`).join('&');
    const hashIdx = url.indexOf('#');
    const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
    const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
    url = base + (base.includes('?') ? (base.endsWith('?') || base.endsWith('&') ? '' : '&') : '?') + qs + hash;
  }

  const headers: [string, string][] = req.headers.filter(enabled).map((h) => [sub(h.name), sub(h.value)]);
  const hasHeader = (n: string) => headers.some(([k]) => k.toLowerCase() === n.toLowerCase());

  switch (req.auth.type) {
    case 'basic': {
      const token = Buffer.from(`${sub(req.auth.username)}:${sub(req.auth.password)}`, 'utf8').toString('base64');
      if (!hasHeader('authorization')) headers.push(['Authorization', `Basic ${token}`]);
      break;
    }
    case 'bearer': {
      const prefix = req.auth.prefix === undefined ? 'Bearer' : sub(req.auth.prefix);
      const token = sub(req.auth.token);
      if (!hasHeader('authorization')) headers.push(['Authorization', prefix ? `${prefix} ${token}` : token]);
      break;
    }
  }

  let body: BuiltRequest['body'];
  const b = req.body;
  const noBody = req.method === 'GET' || req.method === 'HEAD';
  if (!noBody || b.type !== 'none') {
    switch (b.type) {
      case 'json':
        body = sub(b.content ?? '');
        if (!hasHeader('content-type')) headers.push(['Content-Type', contentTypeFor(b.type) as string]);
        break;
      case 'text':
        body = sub(b.content ?? '');
        if (!hasHeader('content-type')) headers.push(['Content-Type', contentTypeFor(b.type) as string]);
        break;
      case 'xml':
        body = sub(b.content ?? '');
        if (!hasHeader('content-type')) headers.push(['Content-Type', contentTypeFor(b.type) as string]);
        break;
      case 'graphql': {
        let variables: unknown = undefined;
        const v = sub(b.variables ?? '').trim();
        if (v) {
          try {
            variables = JSON.parse(v);
          } catch {
            variables = undefined;
          }
        }
        body = JSON.stringify(variables === undefined ? { query: sub(b.content ?? '') } : { query: sub(b.content ?? ''), variables });
        if (!hasHeader('content-type')) headers.push(['Content-Type', contentTypeFor(b.type) as string]);
        break;
      }
      case 'form-urlencoded': {
        const usp = new URLSearchParams();
        for (const f of (b.form ?? []).filter(enabled)) usp.append(sub(f.name), sub(f.value));
        body = usp;
        break;
      }
      case 'form-data': {
        const fd = new FormData();
        for (const f of (b.form ?? []).filter(enabled)) fd.append(sub(f.name), sub(f.value));
        body = fd;
        break;
      }
    }
  }
  if (noBody) body = undefined;

  return { method: req.method, url, headers, body, missingVars: [...missing] };
}
