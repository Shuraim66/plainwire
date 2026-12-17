/**
 * Exporters: Postman Collection v2.1, OpenAPI 3.0, and .http (VS Code REST
 * Client / JetBrains HTTP Client). Pure functions over a folder tree of
 * parsed requests; no vscode import.
 *
 * Secrets: request files hold {{placeholders}}, never .env values, and the
 * exporters never read .env or environments.json. Literal secrets someone
 * typed into a request file are exported as they are (same as copying the
 * file), and the caller warns about that.
 *
 * Every exporter returns warnings for what the target format cannot hold
 * (streaming requests, assertions, captures, pre-run, auth types).
 */
import { ApiRequest, isStreaming, KeyValue } from '../model/schema';

export interface ExportFolder {
  name: string;
  folders: ExportFolder[];
  requests: ApiRequest[];
}
export interface ExportResult { text: string; warnings: string[]; count: number }

const on = (k: KeyValue) => k.enabled !== false;
const pathParamNames = (r: ApiRequest) => new Set((r.pathParams ?? []).map((p) => p.name.trim()).filter(Boolean));

function walk(f: ExportFolder, visit: (r: ApiRequest, trail: string[]) => void, trail: string[] = []): void {
  for (const r of f.requests) visit(r, trail);
  for (const c of f.folders) walk(c, visit, [...trail, c.name]);
}

function lossNotes(r: ApiRequest, target: string, warn: (m: string) => void, opts: { scripts?: boolean; status?: boolean } = {}): void {
  const lost: string[] = [];
  if (r.expect?.assertions?.length) lost.push(`${r.expect.assertions.length} assertion(s)`);
  if (r.expect?.maxTimeMs !== undefined) lost.push('maxTimeMs');
  if (r.expect?.status !== undefined && !opts.status) lost.push('expected status');
  if (r.capture?.length) lost.push(`${r.capture.length} capture(s)`);
  if (r.preRun) lost.push('pre-run');
  if ((r.scripts?.pre || r.scripts?.post) && !opts.scripts) lost.push('scripts');
  if (r.settings && Object.keys(r.settings).length) lost.push('settings');
  if (lost.length) warn(`"${r.name}": not representable in ${target}: ${lost.join(', ')}.`);
}

// ---------------------------------------------------------------- Postman

/**
 * Postman v2.1 URL object. Postman's importer builds the request URL from
 * host/path (raw alone shows an empty URL), so all parts are filled:
 *   {{baseUrl}}/branches/:id?x=1 -> host ["{{baseUrl}}"], path ["branches", ":id"], query, variable.
 */
/** Split on "/" except inside {{variables}}. */
function splitOutsideVars(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s.startsWith('{{', i)) { const c = s.indexOf('}}', i); const end = c < 0 ? s.length : c + 2; cur += s.slice(i, end); i = end - 1; continue; }
    if (s[i] === '/') { out.push(cur); cur = ''; } else cur += s[i];
  }
  out.push(cur);
  return out;
}

export function pmUrlParts(full: string): { protocol?: string; host: string[]; port?: string; path: string[]; query: { key: string; value: string | null }[]; hash?: string } {
  let rest = full.trim();
  let hash: string | undefined;
  const h = rest.indexOf('#');
  if (h >= 0) { hash = rest.slice(h + 1); rest = rest.slice(0, h); }
  const query: { key: string; value: string | null }[] = [];
  const qi = rest.indexOf('?');
  if (qi >= 0) {
    for (const part of rest.slice(qi + 1).split('&').filter(Boolean)) {
      const eq = part.indexOf('=');
      query.push(eq >= 0 ? { key: part.slice(0, eq), value: part.slice(eq + 1) } : { key: part, value: null });
    }
    rest = rest.slice(0, qi);
  }
  let protocol: string | undefined;
  const pm = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(rest);
  if (pm) { protocol = pm[1]; rest = rest.slice(pm[0].length); }
  // Authority ends at the first "/" outside a {{variable}}.
  let i = 0;
  for (; i < rest.length; i++) {
    if (rest.startsWith('{{', i)) { const c = rest.indexOf('}}', i); if (c < 0) { i = rest.length; break; } i = c + 1; continue; }
    if (rest[i] === '/') break;
  }
  let authority = rest.slice(0, i);
  const pathStr = rest.slice(i + 1);
  let port: string | undefined;
  const portM = /:(\d+|\{\{[^}]+\}\})$/.exec(authority);
  if (portM && !authority.startsWith('[')) { port = portM[1]; authority = authority.slice(0, -portM[0].length); }
  else if (/^\[.*\]:(\d+)$/.test(authority)) { port = authority.replace(/^.*\]:/, ''); authority = authority.replace(/:\d+$/, ''); }
  // A host made only of a {{variable}} stays one element; a DNS name splits on dots like Postman does.
  const host = !authority ? [] : /\{\{/.test(authority) || authority.startsWith('[') ? [authority] : authority.split('.');
  const path = i < rest.length ? splitOutsideVars(pathStr) : [];
  return { ...(protocol ? { protocol } : {}), host, ...(port ? { port } : {}), path, query, ...(hash !== undefined ? { hash } : {}) };
}

function pmUrl(r: ApiRequest): Record<string, unknown> {
  const pp = pathParamNames(r);
  // Plainwire {{id}} path params -> Postman :id path variables.
  const url = r.url.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (all, n: string) => (pp.has(n) ? `:${n}` : all));
  const q = r.params.filter((p) => p.name);
  const qs = q.filter(on).map((p) => `${p.name}${p.value !== '' ? '=' + p.value : ''}`).join('&');
  const raw = url + (qs ? (url.includes('?') ? '&' : '?') + qs : '');
  const parts = pmUrlParts(url);
  const out: Record<string, unknown> = { raw };
  if (parts.protocol) out.protocol = parts.protocol;
  out.host = parts.host;
  if (parts.port) out.port = parts.port;
  out.path = parts.path;
  // Query typed into the URL itself, then the params table.
  const query = [...parts.query, ...q.map((p) => ({ key: p.name, value: p.value, ...(on(p) ? {} : { disabled: true }) }))];
  if (query.length) out.query = query;
  if (parts.hash !== undefined) out.hash = parts.hash;
  if (r.pathParams?.length) out.variable = r.pathParams.map((p) => ({ key: p.name, value: p.value }));
  return out;
}

function pmAuth(r: ApiRequest, warn: (m: string) => void): Record<string, unknown> | undefined {
  const a = r.auth;
  const kv = (o: Record<string, string | undefined>) => Object.entries(o).filter(([, v]) => v !== undefined).map(([key, value]) => ({ key, value, type: 'string' }));
  switch (a.type) {
    case 'none': return undefined;
    case 'basic': return { type: 'basic', basic: kv({ username: a.username, password: a.password }) };
    case 'digest': return { type: 'digest', digest: kv({ username: a.username, password: a.password }) };
    case 'bearer':
      if (a.prefix && a.prefix !== 'Bearer') warn(`"${r.name}": bearer prefix "${a.prefix}" is not supported by Postman; exported as Bearer.`);
      return { type: 'bearer', bearer: kv({ token: a.token }) };
    case 'awsv4': return { type: 'awsv4', awsv4: kv({ accessKey: a.accessKeyId, secretKey: a.secretAccessKey, region: a.region, service: a.service, sessionToken: a.sessionToken }) };
    case 'inherit': return undefined;
    case 'ntlm': return { type: 'ntlm', ntlm: kv({ username: a.username, password: a.password, domain: a.domain, workstation: a.workstation }) };
    case 'oauth2': return { type: 'oauth2', oauth2: kv({ grant_type: a.grant === 'client_credentials' ? 'client_credentials' : 'authorization_code', accessTokenUrl: a.tokenUrl, authUrl: a.authUrl, clientId: a.clientId, clientSecret: a.clientSecret, scope: a.scope, client_authentication: a.clientAuth === 'body' ? 'body' : 'header' }) };
  }
}

function pmBody(r: ApiRequest): Record<string, unknown> | undefined {
  const b = r.body;
  switch (b.type) {
    case 'none': return undefined;
    case 'json': case 'text': case 'xml': return { mode: 'raw', raw: b.content ?? '', options: { raw: { language: b.type } } };
    case 'form-urlencoded': return { mode: 'urlencoded', urlencoded: (b.form ?? []).map((f) => ({ key: f.name, value: f.value, ...(on(f) ? {} : { disabled: true }) })) };
    case 'form-data': return { mode: 'formdata', formdata: (b.form ?? []).map((f) => (f.type === 'file' ? { key: f.name, src: f.value, type: 'file' } : { key: f.name, value: f.value, type: 'text' })).map((x, i) => ((b.form ?? [])[i].enabled === false ? { ...x, disabled: true } : x)) };
    case 'graphql': return { mode: 'graphql', graphql: { query: b.content ?? '', variables: b.variables ?? '' } };
    case 'binary': return { mode: 'file', file: { src: b.file ?? '' } };
  }
}

/**
 * pw.* back to pm.* (pw is the pm subset under another name, see docs/SCRIPTING.md).
 * pw.response.status is the number (Postman: pm.response.code); pw.response.statusText the phrase (Postman: pm.response.status).
 */
export const toPm = (code: string) => code
  .replace(/\bpw\.response\.status\b(?!Text)/g, 'pw.response.code')
  .replace(/\bpw\.response\.statusText\b/g, 'pw.response.status')
  .replace(/\bpw\./g, 'pm.');

export function exportPostman(root: ExportFolder): ExportResult {
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  let count = 0;
  const items = (f: ExportFolder): unknown[] => {
    const out: unknown[] = [];
    for (const r of f.requests) {
      if (isStreaming(r)) { warn(`"${r.name}": ${r.protocol} request not exported (Postman v2.1 has no such item).`); continue; }
      count++;
      const request: Record<string, unknown> = {
        method: r.method,
        header: r.headers.filter((h) => h.name).map((h) => ({ key: h.name, value: h.value, ...(on(h) ? {} : { disabled: true }) })),
        url: pmUrl(r),
      };
      const body = pmBody(r);
      if (body) request.body = body;
      const auth = pmAuth(r, warn);
      if (auth) request.auth = auth;
      if (r.docs) request.description = r.docs;
      const event: unknown[] = [];
      if (r.scripts?.pre) event.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: toPm(r.scripts.pre).split('\n') } });
      const test: string[] = [];
      if (r.expect?.status !== undefined) test.push(`pm.test("status is ${r.expect.status}", () => pm.response.to.have.status(${r.expect.status}));`);
      if (r.scripts?.post) test.push(...toPm(r.scripts.post).split('\n'));
      if (test.length) event.push({ listen: 'test', script: { type: 'text/javascript', exec: test } });
      lossNotes(r, 'Postman', warn, { scripts: true, status: true });
      out.push({ name: r.name, request, ...(event.length ? { event } : {}) });
    }
    for (const c of f.folders) out.push({ name: c.name, item: items(c) });
    return out;
  };
  const item = items(root);
  const coll = { info: { name: root.name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json', _exporter_id: 'plainwire' }, item };
  return { text: JSON.stringify(coll, null, 2) + '\n', warnings, count };
}

// ---------------------------------------------------------------- OpenAPI

const VAR_PREFIX = /^\{\{\s*([^}\s]+)\s*\}\}/;

function splitServer(url: string): { server: string; path: string } | undefined {
  const v = VAR_PREFIX.exec(url);
  if (v) return { server: v[0], path: url.slice(v[0].length) || '/' };
  try {
    const u = new URL(url.replace(/\{\{[^}]+\}\}/g, (m) => encodeURIComponent(m)));
    const origin = u.origin;
    return { server: origin, path: decodeURIComponent(url.slice(url.indexOf(u.host) + u.host.length).replace(/[?#].*$/, '')) || '/' };
  } catch { return undefined; }
}

function exampleOf(content: string | undefined): unknown {
  try { return JSON.parse(content ?? ''); } catch { return undefined; }
}

/**
 * OpenAPI 3.0.3 document. `vars` (optional) resolves a server like {{baseUrl}}
 * to its value from a non-secret environment so the spec has a real server URL.
 */
export function exportOpenApi(root: ExportFolder, vars: Record<string, string> = {}): ExportResult & { doc: Record<string, unknown> } {
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  const paths: Record<string, Record<string, unknown>> = {};
  const servers = new Map<string, string>();
  const schemes: Record<string, unknown> = {};
  const opIds = new Set<string>();
  let count = 0;
  walk(root, (r, trail) => {
    if (isStreaming(r)) { warn(`"${r.name}": ${r.protocol} request not exported (OpenAPI describes HTTP operations).`); return; }
    const sp = splitServer(r.url.replace(/[?#].*$/, ''));
    if (!sp) { warn(`"${r.name}": URL "${r.url}" has no host or {{baseUrl}} prefix; not exported.`); return; }
    const serverUrl = sp.server.startsWith('{{') ? vars[VAR_PREFIX.exec(sp.server)![1]] ?? sp.server : sp.server;
    if (!servers.has(serverUrl)) servers.set(serverUrl, sp.server);
    // {{name}} in the path -> {name} path parameter.
    const pathParams: string[] = [];
    const oaPath = sp.path.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (_m, n: string) => { pathParams.push(n); return `{${n}}`; });
    const method = r.method.toLowerCase();
    paths[oaPath] ??= {};
    if (paths[oaPath][method]) { warn(`"${r.name}": ${r.method} ${oaPath} already exported by another request; skipped.`); return; }
    count++;
    let opId = r.name.replace(/[^A-Za-z0-9]+(.)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : '')).replace(/^./, (c) => c.toLowerCase()) || method;
    for (let n = 2; opIds.has(opId); n++) opId = opId.replace(/\d*$/, String(n));
    opIds.add(opId);
    const params: unknown[] = [];
    const ppv = new Map((r.pathParams ?? []).map((p) => [p.name, p.value]));
    for (const n of pathParams) params.push({ name: n, in: 'path', required: true, schema: { type: 'string' }, ...(ppv.get(n) ? { example: ppv.get(n) } : {}) });
    // Query typed into the URL itself (e.g. {{baseUrl}}/items?page=1) is a parameter too.
    const urlQuery = (/\?([^#]*)/.exec(r.url)?.[1] ?? '').split('&').filter(Boolean).map((kv) => { const i = kv.indexOf('='); return { name: i >= 0 ? kv.slice(0, i) : kv, value: i >= 0 ? kv.slice(i + 1) : '' }; });
    for (const q of [...urlQuery, ...r.params].filter((p, i, a) => p.name && a.findIndex((x) => x.name === p.name) === i)) params.push({ name: q.name, in: 'query', required: false, schema: { type: 'string' }, ...(q.value && !q.value.includes('{{') ? { example: q.value } : {}) });
    for (const h of r.headers.filter((x) => x.name && !/^(authorization|content-type|accept|cookie)$/i.test(x.name))) params.push({ name: h.name, in: 'header', required: false, schema: { type: 'string' } });
    const op: Record<string, unknown> = { operationId: opId, summary: r.name };
    if (trail.length) op.tags = [trail.join('/')];
    if (r.docs) op.description = r.docs;
    if (params.length) op.parameters = params;
    const b = r.body;
    const mt = b.type === 'json' ? 'application/json' : b.type === 'xml' ? 'application/xml' : b.type === 'text' ? 'text/plain' : b.type === 'form-urlencoded' ? 'application/x-www-form-urlencoded' : b.type === 'form-data' ? 'multipart/form-data' : b.type === 'binary' ? 'application/octet-stream' : b.type === 'graphql' ? 'application/json' : '';
    if (mt) {
      let media: Record<string, unknown> = {};
      if (b.type === 'json') { const ex = exampleOf(b.content); media = ex !== undefined ? { example: ex } : {}; }
      else if (b.type === 'graphql') media = { example: { query: b.content ?? '', variables: exampleOf(b.variables) } };
      else if (b.type === 'form-urlencoded' || b.type === 'form-data') media = { schema: { type: 'object', properties: Object.fromEntries((b.form ?? []).filter((f) => f.name).map((f) => [f.name, f.type === 'file' ? { type: 'string', format: 'binary' } : { type: 'string' }])) } };
      else if (b.type === 'binary') media = { schema: { type: 'string', format: 'binary' } };
      else if (b.content) media = { example: b.content };
      op.requestBody = { content: { [mt]: media } };
    }
    const st = r.expect?.status !== undefined ? String(r.expect.status) : '200';
    op.responses = { [st]: { description: r.expect?.status !== undefined ? 'Expected response' : 'OK' } };
    const a = r.auth;
    if (a.type === 'bearer') { schemes.bearerAuth = { type: 'http', scheme: 'bearer' }; op.security = [{ bearerAuth: [] }]; }
    else if (a.type === 'basic') { schemes.basicAuth = { type: 'http', scheme: 'basic' }; op.security = [{ basicAuth: [] }]; }
    else if (a.type === 'digest') { schemes.digestAuth = { type: 'http', scheme: 'digest' }; op.security = [{ digestAuth: [] }]; }
    else if (a.type === 'oauth2') {
      const name = `oauth2_${a.grant}`;
      schemes[name] = { type: 'oauth2', flows: a.grant === 'client_credentials' ? { clientCredentials: { tokenUrl: a.tokenUrl, scopes: {} } } : { authorizationCode: { authorizationUrl: a.authUrl ?? '', tokenUrl: a.tokenUrl, scopes: {} } } };
      op.security = [{ [name]: (a.scope ?? '').split(/\s+/).filter(Boolean) }];
    } else if (a.type === 'awsv4' || a.type === 'ntlm') warn(`"${r.name}": ${a.type === 'ntlm' ? 'NTLM' : 'AWS SigV4'} auth has no OpenAPI security scheme; not exported.`);
    lossNotes(r, 'OpenAPI', warn, { scripts: false, status: true });
    paths[oaPath][method] = op;
  });
  const doc: Record<string, unknown> = {
    openapi: '3.0.3',
    info: { title: root.name, version: '1.0.0', description: 'Exported from Plainwire.' },
    servers: [...servers.keys()].map((url) => ({ url })),
    paths,
  };
  if (Object.keys(schemes).length) doc.components = { securitySchemes: schemes };
  if ([...servers.keys()].some((u) => u.startsWith('{{'))) warn('Some servers are {{variables}} with no value in the chosen environment; edit "servers" in the spec.');
  return { doc, text: JSON.stringify(doc, null, 2) + '\n', warnings, count };
}

// ---------------------------------------------------------------- .http

export function exportHttpFile(root: ExportFolder): ExportResult {
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  const blocks: string[] = [];
  let count = 0;
  walk(root, (r, trail) => {
    const title = [...trail, r.name].join(' / ');
    if (isStreaming(r)) { warn(`"${r.name}": ${r.protocol} request not exported (.http files hold HTTP requests).`); return; }
    count++;
    const lines: string[] = [`### ${title}`];
    // Request docs as comment lines, so they survive in the .http file.
    if (r.docs) for (const d of r.docs.replace(/\r\n?/g, '\n').split('\n')) lines.push(d.trim() ? `# ${d}` : '#');
    const pp = new Map((r.pathParams ?? []).filter(on).map((p) => [p.name, p.value]));
    // Path params: substituted when they have a literal value; otherwise left as {{name}} (a .http variable).
    let url = r.url.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (all, n: string) => (pp.get(n) ? pp.get(n)! : all));
    const q = r.params.filter((p) => p.name && on(p)).map((p) => `${p.name}${p.value !== '' ? '=' + p.value : ''}`);
    if (q.length) url += (url.includes('?') ? '&' : '?') + q.join('&');
    lines.push(`${r.method} ${url}`);
    const headers = r.headers.filter((h) => h.name && on(h)).map((h) => `${h.name}: ${h.value}`);
    const a = r.auth;
    if (a.type === 'bearer') headers.push(`Authorization: ${a.prefix ?? 'Bearer'} ${a.token}`);
    else if (a.type === 'basic') headers.push(`Authorization: Basic ${a.username} ${a.password}`);
    else if (a.type === 'digest') headers.push(`Authorization: Digest ${a.username} ${a.password}`);
    else if (a.type !== 'none') { lines.splice(1, 0, `# auth: ${a.type} is not exported; add it by hand`); warn(`"${r.name}": ${a.type} auth not exported to .http.`); }
    const has = (n: string) => headers.some((h) => h.toLowerCase().startsWith(n.toLowerCase() + ':'));
    const b = r.body;
    let body: string | undefined;
    switch (b.type) {
      case 'json': if (!has('content-type')) headers.push('Content-Type: application/json'); body = b.content ?? ''; break;
      case 'xml': if (!has('content-type')) headers.push('Content-Type: application/xml'); body = b.content ?? ''; break;
      case 'text': body = b.content ?? ''; break;
      case 'form-urlencoded':
        if (!has('content-type')) headers.push('Content-Type: application/x-www-form-urlencoded');
        body = (b.form ?? []).filter((f) => f.name && on(f)).map((f) => `${encodeURIComponent(f.name)}=${f.value.includes('{{') ? f.value : encodeURIComponent(f.value)}`).join('&\n');
        break;
      case 'form-data': {
        const boundary = 'PlainwireBoundary';
        headers.push(`Content-Type: multipart/form-data; boundary=${boundary}`);
        const parts: string[] = [];
        for (const f of (b.form ?? []).filter((x) => x.name && on(x))) {
          if (f.type === 'file') parts.push(`--${boundary}\nContent-Disposition: form-data; name="${f.name}"; filename="${(f.fileName ?? f.value).split(/[\\/]/).pop()}"${f.contentType ? `\nContent-Type: ${f.contentType}` : ''}\n\n< ${f.value}`);
          else parts.push(`--${boundary}\nContent-Disposition: form-data; name="${f.name}"\n\n${f.value}`);
        }
        body = parts.join('\n') + `\n--${boundary}--`;
        break;
      }
      case 'graphql': headers.push('X-REQUEST-TYPE: GraphQL'); body = (b.content ?? '') + (b.variables?.trim() ? `\n\n${b.variables}` : ''); break;
      case 'binary': body = `< ${b.file ?? ''}`; break;
    }
    lines.push(...headers);
    if (body !== undefined) lines.push('', body);
    lossNotes(r, '.http', warn);
    blocks.push(lines.join('\n'));
  });
  return { text: blocks.join('\n\n') + '\n', warnings, count };
}
