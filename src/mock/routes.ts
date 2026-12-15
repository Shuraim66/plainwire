/**
 * Mock routes from request files (their "mock" response) or from an OpenAPI
 * 3 document (response examples, or samples from schemas via
 * openapi-sampler). Pure: no sockets, no vscode. See docs/MOCK.md.
 */
import { sample } from 'openapi-sampler';
import type { ApiRequest, KeyValue } from '../model/schema';
import { firstExample } from '../importers/openapi';

export interface MockResp {
  status: number;
  headers: [string, string][];
  body: string;
  delayMs?: number;
}

export interface MockRoute {
  method: string;
  /** Display pattern, e.g. /users/:id */
  pattern: string;
  /** Literal segment, or null for a parameter. */
  segments: (string | null)[];
  /** Request label or "GET /users/{id}" (OpenAPI). */
  source: string;
  /** Default response first; more by status (OpenAPI) for "Prefer: code=". */
  responses: MockResp[];
}

const enabled = (h: KeyValue) => h.enabled !== false && h.name.trim() !== '';

/** Path pattern of a request URL: drops scheme/host and a leading {{baseUrl}}; {{x}} and :x segments are parameters. */
export function pathPattern(rawUrl: string): (string | null)[] {
  let u = rawUrl.trim().replace(/[?#].*$/, '');
  u = u.replace(/^\{\{\s*[^}]+\s*\}\}(?=\/|$)/, '');
  u = u.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '');
  return u.split('/').filter((x) => x !== '').map((seg) => (/^\{\{[^}]+\}\}$/.test(seg) || /^:[A-Za-z_]/.test(seg) || /^\{[^}]+\}$/.test(seg) ? null : safeDecode(seg)));
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function display(segs: (string | null)[], names?: string[]): string {
  let k = 0;
  return '/' + segs.map((s) => (s === null ? `:${names?.[k++] ?? 'param'}` : s)).join('/');
}

export function routesFromRequests(items: { label: string; request: ApiRequest }[]): { routes: MockRoute[]; warnings: string[] } {
  const routes: MockRoute[] = [];
  const warnings: string[] = [];
  for (const { label, request: r } of items) {
    if (r.protocol && r.protocol !== 'http') continue;
    const segments = pathPattern(r.url);
    const m = r.mock;
    const status = m?.status ?? r.expect?.status ?? 200;
    const headers: [string, string][] = (m?.headers ?? []).filter(enabled).map((h) => [h.name, h.value]);
    const body = m?.body ?? '';
    if (body && !headers.some(([k]) => k.toLowerCase() === 'content-type')) headers.push(['Content-Type', /^\s*[[{]/.test(body) ? 'application/json' : 'text/plain; charset=utf-8']);
    if (!m) warnings.push(`${label}: no mock response set; serving ${status} with an empty body.`);
    const names = [...r.url.matchAll(/\{\{\s*([^}]+?)\s*\}\}|\/:([A-Za-z_][\w]*)/g)].map((x) => x[1] ?? x[2]).filter((n) => !/^base/i.test(n));
    const route: MockRoute = { method: r.method, pattern: display(segments, names), segments, source: label, responses: [{ status, headers, body, ...(m?.delayMs ? { delayMs: m.delayMs } : {}) }] };
    const dup = routes.find((x) => routeKey(x) === routeKey(route));
    if (dup) {
      warnings.push(`${label}: ${route.method} ${route.pattern} is already served by "${dup.source}"; ignored.`);
      continue;
    }
    routes.push(route);
  }
  return { routes, warnings };
}

const routeKey = (r: MockRoute) => r.method + ' ' + r.segments.map((s) => (s === null ? '\u0000' : s)).join('/');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

function responseFor(code: string, resp: Any, where: string, warn: (m: string) => void): MockResp | undefined {
  const status = code === 'default' ? 500 : /^[1-5]XX$/i.test(code) ? Number(code[0]) * 100 : Number(code);
  if (!Number.isInteger(status) || status < 100 || status > 599) return undefined;
  const headers: [string, string][] = [];
  let body = '';
  const content = resp && typeof resp === 'object' ? resp.content : undefined;
  if (content && typeof content === 'object') {
    const types = Object.keys(content);
    const ct = types.find((t) => /json/i.test(t)) ?? types[0];
    if (ct) {
      const media = content[ct];
      const ex = firstExample(media);
      let value: unknown = ex.found ? ex.value : undefined;
      if (!ex.found && media?.schema) {
        try {
          value = sample(media.schema, { skipReadOnly: false, skipWriteOnly: true, quiet: true } as Any);
        } catch (e) {
          warn(`${where} ${code}: could not sample the schema (${(e as Error).message}).`);
        }
      }
      if (value !== undefined) {
        body = typeof value === 'string' && !/json/i.test(ct) ? value : JSON.stringify(value, null, 2);
        headers.push(['Content-Type', /json/i.test(ct) ? 'application/json' : ct]);
      }
    }
  }
  if (resp?.headers && typeof resp.headers === 'object') {
    for (const [name, h] of Object.entries<Any>(resp.headers)) {
      if (/^content-type$/i.test(name)) continue;
      const ex = firstExample(h);
      if (ex.found && ex.value !== undefined && typeof ex.value !== 'object') headers.push([name, String(ex.value)]);
    }
  }
  return { status, headers, body };
}

/** Routes from a dereferenced OpenAPI 3 document. Also mounted under the first server's base path, if any. */
export function routesFromOpenApi(spec: Any): { routes: MockRoute[]; warnings: string[] } {
  const routes: MockRoute[] = [];
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  let base = '';
  const s0 = Array.isArray(spec?.servers) ? spec.servers[0]?.url : undefined;
  if (typeof s0 === 'string') {
    const p = s0.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/\{[^}]+\}/g, '').replace(/\/+$/, '');
    if (p.startsWith('/') && p !== '/') base = p;
  }
  for (const [p, item] of Object.entries<Any>(spec?.paths ?? {})) {
    if (!item || typeof item !== 'object') continue;
    for (const m of METHODS) {
      const op = item[m];
      if (!op || typeof op !== 'object') continue;
      const where = `${m.toUpperCase()} ${p}`;
      const resps: MockResp[] = [];
      for (const [code, resp] of Object.entries<Any>(op.responses ?? {})) {
        const r = responseFor(code, resp, where, warn);
        if (r) resps.push(r);
      }
      if (!resps.length) {
        warn(`${where}: no responses defined; serving 200 with an empty body.`);
        resps.push({ status: 200, headers: [], body: '' });
      }
      // Default: lowest 2xx, else lowest status.
      resps.sort((a, b) => rank(a.status) - rank(b.status));
      const names = [...p.matchAll(/\{([^}]+)\}/g)].map((x) => x[1]);
      for (const prefix of base ? ['', base] : ['']) {
        const segments = pathPattern(prefix + p);
        routes.push({ method: m.toUpperCase(), pattern: display(segments, names), segments, source: where, responses: resps });
      }
    }
  }
  return { routes, warnings };
}

const rank = (s: number) => (s >= 200 && s < 300 ? s - 1000 : s);

export type MatchResult = { route: MockRoute } | { methods: string[] } | undefined;

/** Most specific route for method + path; { methods } when only the method differs (405). */
export function matchRoute(routes: MockRoute[], method: string, path: string): MatchResult {
  const segs = path.replace(/[?#].*$/, '').split('/').filter((x) => x !== '').map(safeDecode);
  const fits = routes.filter((r) => r.segments.length === segs.length && r.segments.every((s, i) => s === null || s === segs[i]));
  if (!fits.length) return undefined;
  const score = (r: MockRoute) => r.segments.reduce<number>((n, s, i) => n + (s === null ? 0 : 2 ** (segs.length - i)), 0);
  const m = method.toUpperCase();
  const same = fits.filter((r) => r.method === m || (m === 'HEAD' && r.method === 'GET'));
  if (!same.length) return { methods: [...new Set(fits.map((r) => r.method))].sort() };
  same.sort((a, b) => score(b) - score(a) || (a.method === m ? -1 : 1));
  return { route: same[0] };
}

/** Pick the response for a "Prefer: code=404" header (Prism-style), else the default. */
export function pickResponse(route: MockRoute, prefer: string | undefined): MockResp {
  const code = prefer ? /(?:^|[;,\s])code=(\d{3})/.exec(prefer)?.[1] : undefined;
  return (code && route.responses.find((r) => r.status === Number(code))) || route.responses[0];
}
