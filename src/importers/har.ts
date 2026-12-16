/**
 * HAR 1.2 import (browser DevTools "Save all as HAR", proxies, Insomnia/Charles
 * exports). One request per entry, one folder per host. Responses are not
 * imported. Literal secrets (Authorization, Cookie, API key headers) are moved
 * to .env by the writer like every other importer.
 *
 * Dropped on purpose: HTTP/2 pseudo headers (":authority"), and headers the
 * sender sets itself (Host, Content-Length, Connection, Accept-Encoding).
 * Browser noise (sec-ch-*, sec-fetch-*) is dropped too, with one warning.
 */
import { FormField, HTTP_METHODS, HttpMethod, KeyValue, newRequest } from '../model/schema';
import { emptyResult, ImportFolder, ImportResult } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const s = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : String(v));

export const MAX_HAR_ENTRIES = 2000;
const SENDER_HEADERS = /^(host|content-length|connection|accept-encoding|transfer-encoding|keep-alive|upgrade)$/i;
const BROWSER_NOISE = /^(sec-ch-|sec-fetch-|sec-gpc$|upgrade-insecure-requests$|priority$)/i;

export function isHar(json: Any): boolean {
  return !!json && typeof json === 'object' && !Array.isArray(json) && !!json.log && typeof json.log === 'object' && Array.isArray(json.log.entries);
}

export function importHar(json: Any, source = 'HAR file'): ImportResult {
  const out = emptyResult(source);
  const entries: Any[] = json.log.entries.filter((e: Any) => e && typeof e === 'object' && e.request && typeof e.request === 'object');
  if (entries.length > MAX_HAR_ENTRIES) out.warnings.push(`Only the first ${MAX_HAR_ENTRIES} of ${entries.length} entries were imported.`);
  const root: ImportFolder = { name: s(json.log.creator?.name) ? `HAR (${s(json.log.creator.name)})` : 'HAR import', folders: [], requests: [] };
  const byHost = new Map<string, ImportFolder>();
  let noise = 0;
  let skipped = 0;
  for (const e of entries.slice(0, MAX_HAR_ENTRIES)) {
    const r = e.request;
    let u: URL;
    try { u = new URL(s(r.url)); } catch { skipped++; continue; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { skipped++; continue; }
    const method = s(r.method).toUpperCase();
    const ok = (HTTP_METHODS as readonly string[]).includes(method);
    const name = `${method || 'GET'} ${u.pathname}`.slice(0, 120);
    if (!ok) out.warnings.push(`"${name}": method ${method} not supported; imported as GET.`);
    // Query string goes to params (HAR repeats it in queryString; the URL is the source of truth).
    const params: KeyValue[] = [...u.searchParams].map(([k, v]) => ({ name: k, value: v }));
    u.search = '';
    u.hash = '';
    const req = newRequest(name, (ok ? method : 'GET') as HttpMethod, u.toString());
    req.params = params;
    const headers: KeyValue[] = [];
    for (const h of Array.isArray(r.headers) ? r.headers : []) {
      const hn = s(h?.name);
      if (!hn || hn.startsWith(':') || SENDER_HEADERS.test(hn)) continue;
      if (BROWSER_NOISE.test(hn)) { noise++; continue; }
      headers.push({ name: hn, value: s(h.value) });
    }
    req.headers = headers;
    const pd = r.postData;
    if (pd && typeof pd === 'object') {
      const mime = s(pd.mimeType).toLowerCase();
      if (mime.includes('x-www-form-urlencoded')) {
        const form = Array.isArray(pd.params) && pd.params.length
          ? pd.params.map((p: Any) => ({ name: s(p.name), value: s(p.value) }))
          : [...new URLSearchParams(s(pd.text))].map(([k, v]) => ({ name: k, value: v }));
        req.body = { type: 'form-urlencoded', form };
      } else if (mime.includes('multipart/form-data')) {
        const form: FormField[] = [];
        let files = 0;
        for (const p of Array.isArray(pd.params) ? pd.params : []) {
          if (p?.fileName) { files++; continue; }
          form.push({ name: s(p?.name), value: s(p?.value) });
        }
        if (files) out.warnings.push(`"${name}": ${files} file part(s) in multipart body not imported (HAR does not keep file contents or paths); add them in the Body tab.`);
        req.body = { type: 'form-data', form };
        req.headers = req.headers.filter((h) => h.name.toLowerCase() !== 'content-type'); // boundary is generated on send
      } else if (s(pd.text)) {
        const text = s(pd.text);
        const gql = mime.includes('json') ? graphqlBody(text) : undefined;
        if (gql) req.body = gql;
        else req.body = { type: mime.includes('json') ? 'json' : mime.includes('xml') ? 'xml' : 'text', content: text };
      }
    }
    const host = u.host;
    let f = byHost.get(host);
    if (!f) { f = { name: host, folders: [], requests: [] }; byHost.set(host, f); root.folders.push(f); }
    f.requests.push(req);
  }
  if (noise) out.warnings.push(`${noise} browser-only header(s) (sec-ch-*, sec-fetch-*, ...) were dropped.`);
  if (skipped) out.skipped.push(`${skipped} entr${skipped === 1 ? 'y' : 'ies'} with a non-HTTP(S) or invalid URL skipped.`);
  out.warnings.push('HAR import: responses, timings and cookies stored outside the Cookie header are not imported. Cookie and Authorization values are moved to .env.');
  if (root.folders.length) out.collections.push(root);
  return out;
}

/** {"query": "...", "variables": {...}} -> GraphQL body; anything else -> undefined. */
function graphqlBody(text: string): { type: 'graphql'; content: string; variables: string } | undefined {
  try {
    const j = JSON.parse(text);
    if (j && typeof j === 'object' && !Array.isArray(j) && typeof j.query === 'string' && Object.keys(j).every((k) => ['query', 'variables', 'operationName'].includes(k))) {
      return { type: 'graphql', content: j.query, variables: j.variables ? JSON.stringify(j.variables, null, 2) : '' };
    }
  } catch { /* not JSON */ }
  return undefined;
}
