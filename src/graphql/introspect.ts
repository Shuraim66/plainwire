/**
 * GraphQL schema fetching by introspection (extension side, no vscode
 * import). The introspection request reuses the request's URL, headers,
 * auth, settings and client certificate; only the body becomes the standard
 * introspection query (graphql-js getIntrospectionQuery) and assertions and
 * captures are dropped. Callers run the usual host confirmation first.
 */
import { getIntrospectionQuery } from 'graphql/utilities/getIntrospectionQuery';
import type { ApiRequest } from '../model/schema';
import type { ResponseData } from '../http/send';

export const INTROSPECTION_QUERY = getIntrospectionQuery({ descriptions: true, inputValueDeprecation: true });

export function introspectionRequest(req: ApiRequest): ApiRequest {
  const r: ApiRequest = { ...req, method: 'POST', body: { type: 'graphql', content: INTROSPECTION_QUERY, variables: '' } };
  delete r.expect;
  delete r.capture;
  return r;
}

export type IntrospectionResult = { ok: true; data: unknown } | { ok: false; error: string };

/** Check an introspection response (already redacted). Never throws. */
export function parseIntrospectionResponse(res: ResponseData): IntrospectionResult {
  if (res.error) return { ok: false, error: `Schema fetch failed: ${res.error}` };
  if (res.truncated) return { ok: false, error: 'Schema fetch failed: the introspection response is larger than 5 MB.' };
  let v: { data?: { __schema?: unknown }; errors?: { message?: unknown }[] };
  try {
    v = JSON.parse(res.body);
  } catch {
    return { ok: false, error: `Schema fetch failed: HTTP ${res.status}, the response is not JSON.` };
  }
  if (v && v.data && typeof v.data === 'object' && v.data.__schema && typeof v.data.__schema === 'object') return { ok: true, data: v.data };
  const msg = Array.isArray(v?.errors) && v.errors.length ? v.errors.map((e) => String(e?.message ?? '')).filter(Boolean).slice(0, 3).join('; ') : '';
  if (msg) return { ok: false, error: `Schema fetch failed (HTTP ${res.status}): ${msg}. Introspection may be disabled on this server.` };
  return { ok: false, error: `Schema fetch failed: HTTP ${res.status}, no __schema in the response. Is this a GraphQL endpoint?` };
}

/**
 * Session cache of introspection results by resolved URL (memory only,
 * never written to disk). Bounded so a long session cannot grow unbounded.
 */
export class SchemaCache {
  private m = new Map<string, { data: unknown; fetchedAt: string }>();
  constructor(private max = 20) {}
  get(url: string) { return this.m.get(url); }
  set(url: string, data: unknown, fetchedAt: string) {
    this.m.delete(url);
    this.m.set(url, { data, fetchedAt });
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
  clear() { this.m.clear(); }
}
