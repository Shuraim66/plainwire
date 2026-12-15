/** Turn an ApiRequest + variables into a concrete HTTP request. Pure. */
import { ApiRequest, KeyValue } from '../model/schema';
import { substitute, VarMap } from '../model/variables';
import { contentTypeFor } from '../model/bodyFormat';
import type { FileReader } from './files';
import { guessContentType } from './files';

export interface BuiltRequest {
  method: string;
  url: string;
  headers: [string, string][];
  body?: string | URLSearchParams | FormData | Uint8Array;
  missingVars: string[];
  /** Set when a file upload could not be read (nothing must be sent). Never contains file contents. */
  fileError?: string;
}

const enabled = (kv: KeyValue) => kv.enabled !== false && kv.name.trim() !== '';

/**
 * `readFile` is needed for file uploads; without it (URL preview, host
 * check) file fields produce a fileError and no file is touched.
 */
export function buildRequest(req: ApiRequest, maps: VarMap[], readFile?: FileReader): BuiltRequest {
  const missing = new Set<string>();
  let fileError: string | undefined;
  const read = (p: string) => {
    if (fileError || req.method === 'GET' || req.method === 'HEAD') return undefined;
    if (!readFile) { fileError = 'File upload: files can only be read when sending.'; return undefined; }
    try {
      return readFile(p);
    } catch (e) {
      fileError = (e as Error).message;
      return undefined;
    }
  };
  const sub = (s: string) => {
    const r = substitute(s, ...maps);
    r.missing.forEach((m) => missing.add(m));
    return r.text;
  };

  // Path params: a request-level value wins for {{name}} in the URL; empty falls back to the environment.
  const pathMap: VarMap = {};
  for (const pp of (req.pathParams ?? []).filter(enabled)) if (pp.value !== '') pathMap[pp.name.trim()] = sub(pp.value);
  const u = substitute(req.url.trim(), pathMap, ...maps);
  u.missing.forEach((m) => missing.add(m));
  let url = u.text;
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
      if (!hasHeader('authorization')) headers.push(['Authorization', bearerHeaderValue(prefix, token)]);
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
        for (const f of (b.form ?? []).filter(enabled)) {
          if (f.type !== 'file') { fd.append(sub(f.name), sub(f.value)); continue; }
          const p = sub(f.value).trim();
          const file = read(p);
          if (!file) continue;
          const fileName = f.fileName ? sub(f.fileName) : file.baseName;
          const type = f.contentType ? sub(f.contentType) : guessContentType(fileName);
          fd.append(sub(f.name), new Blob([file.data as Uint8Array<ArrayBuffer>], { type }), fileName);
        }
        body = fd;
        break;
      }
      case 'binary': {
        const file = read(sub(b.file ?? '').trim());
        if (file) body = file.data;
        if (!hasHeader('content-type')) headers.push(['Content-Type', contentTypeFor(b.type) as string]);
        break;
      }
    }
  }
  if (noBody) body = undefined;

  const out: BuiltRequest = { method: req.method, url, headers, body, missingVars: [...missing] };
  if (fileError && !noBody) out.fileError = fileError;
  return out;
}

/**
 * Authorization value for Bearer auth. A token that already starts with the
 * prefix and whitespace ("Bearer abc", any case) is sent as-is, so pasting a
 * whole header value does not produce "Bearer Bearer abc". Mirrors the Go CLI.
 */
export function bearerHeaderValue(prefix: string, token: string): string {
  if (!prefix) return token;
  const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^${esc}\\s+\\S`, 'i').test(token.trimStart())) return token.trimStart();
  return `${prefix} ${token}`;
}
