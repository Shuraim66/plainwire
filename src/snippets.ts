import { bearerHeaderValue } from './http/build';
/**
 * Code snippets for a request: cURL, JavaScript fetch, Python requests, Go
 * net/http. Pure (no vscode import).
 *
 * Secrets never reach a snippet through Plainwire: {{variables}} are left as
 * written (nothing is resolved from .env or environments), OAuth2 tokens
 * become a marked <PLACEHOLDER>, file uploads are referenced by path and
 * never read. Values typed literally into the request file appear as typed.
 */
import { ApiRequest, FormField } from './model/schema';
import { buildRequest } from './http/build';
import { toCurl } from './curl';

export type SnippetLang = 'curl' | 'fetch' | 'python' | 'go';

export const SNIPPET_LANGS: { id: SnippetLang; label: string; detail: string }[] = [
  { id: 'curl', label: 'cURL', detail: 'POSIX shell' },
  { id: 'fetch', label: 'JavaScript (fetch)', detail: 'Node 18+ or browser' },
  { id: 'python', label: 'Python (requests)', detail: 'pip install requests' },
  { id: 'go', label: 'Go (net/http)', detail: 'standard library only' },
];

export const OAUTH2_PLACEHOLDER = '<OAUTH2_ACCESS_TOKEN>';

type Body =
  | { kind: 'none' }
  | { kind: 'text'; text: string }
  | { kind: 'urlencoded'; fields: [string, string][] }
  | { kind: 'multipart'; fields: FormField[] }
  | { kind: 'file'; path: string };

interface Ir {
  method: string;
  url: string;
  headers: [string, string][];
  basic?: { user: string; pass: string };
  oauth2TokenUrl?: string;
  /** Auth / TLS the snippet does not implement (digest, SigV4, client certificate). */
  unsupported?: string[];
  body: Body;
  insecure: boolean;
  noRedirects: boolean;
  maxRedirects?: number;
  timeoutMs?: number;
}

function toIr(req: ApiRequest): Ir {
  // Build without auth (added natively per language) and without variables.
  const b = buildRequest({ ...req, auth: { type: 'none' } }, []);
  let url = b.url;
  // buildRequest prefixes scheme-less URLs; keep "{{base}}/x" as written.
  if (/^http:\/\/\{\{/.test(url) && !/^http:\/\//i.test(req.url.trim())) url = url.slice('http://'.length);
  const headers = b.headers.filter(([k, v]) => !(k.toLowerCase() === 'content-type' && /^multipart\/form-data/i.test(v) && !/boundary=/i.test(v)));
  const hasAuthHeader = headers.some(([k]) => k.toLowerCase() === 'authorization');
  const ir: Ir = {
    method: b.method,
    url,
    headers,
    body: { kind: 'none' },
    insecure: req.settings?.verifySsl === false,
    noRedirects: req.settings?.followRedirects === false,
    maxRedirects: req.settings?.maxRedirects,
    timeoutMs: req.settings?.timeoutMs,
  };
  const un: string[] = [];
  if (req.auth.type === 'digest') un.push('Digest auth');
  if (req.auth.type === 'awsv4') un.push('AWS Signature v4');
  if (req.settings?.clientCert) un.push('the client certificate (mTLS)');
  if (un.length) ir.unsupported = un;
  if (!hasAuthHeader) {
    if (req.auth.type === 'basic') ir.basic = { user: req.auth.username, pass: req.auth.password };
    else if (req.auth.type === 'bearer') {
      const prefix = req.auth.prefix === undefined ? 'Bearer' : req.auth.prefix;
      ir.headers.push(['Authorization', bearerHeaderValue(prefix, req.auth.token)]);
    } else if (req.auth.type === 'oauth2') {
      ir.oauth2TokenUrl = req.auth.tokenUrl;
      ir.headers.push(['Authorization', `Bearer ${OAUTH2_PLACEHOLDER}`]);
    }
  }
  const noBody = req.method === 'GET' || req.method === 'HEAD';
  if (noBody) return ir;
  if (typeof b.body === 'string') ir.body = { kind: 'text', text: b.body };
  else if (b.body instanceof URLSearchParams) {
    ir.body = { kind: 'urlencoded', fields: [...b.body.entries()] };
    if (!ir.headers.some(([k]) => k.toLowerCase() === 'content-type')) ir.headers.push(['Content-Type', 'application/x-www-form-urlencoded']);
  } else if (req.body.type === 'form-data') ir.body = { kind: 'multipart', fields: (req.body.form ?? []).filter((f) => f.enabled !== false && f.name.trim() !== '') };
  else if (req.body.type === 'binary') ir.body = { kind: 'file', path: (req.body.file ?? '').trim() };
  return ir;
}

function notes(ir: Ir, c: string): string[] {
  const out: string[] = [];
  if (ir.unsupported) out.push(`${c} Not included: ${ir.unsupported.join(', ')}. Add it with your HTTP library (cURL export supports all three).`);
  if (ir.oauth2TokenUrl !== undefined) out.push(`${c} ${OAUTH2_PLACEHOLDER}: get a client_credentials token from ${ir.oauth2TokenUrl || '(token URL)'} first.`);
  if (/\{\{[^}]+\}\}/.test(JSON.stringify(ir))) out.push(`${c} Replace {{variables}} with real values (Plainwire does not resolve them into snippets, so secrets stay out).`);
  if (ir.insecure) out.push(`${c} WARNING: TLS certificate verification is OFF for this request (settings.verifySsl = false).`);
  return out;
}

const js = (s: string) => JSON.stringify(s);
/** Go interpreted string literal (JSON escapes are valid Go except lone surrogates). */
const goStr = (s: string) => JSON.stringify(s.replace(/[\uD800-\uDFFF]/g, (ch, i, all) => {
  const code = ch.charCodeAt(0);
  const next = all.charCodeAt(i + 1);
  const prev = all.charCodeAt(i - 1);
  if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) return ch;
  if (code >= 0xdc00 && prev >= 0xd800 && prev <= 0xdbff) return ch;
  return '�';
}));
const pyStr = (s: string) => JSON.stringify(s);

export function toFetch(req: ApiRequest): string {
  const ir = toIr(req);
  const lines: string[] = [...notes(ir, '//')];
  if (ir.insecure) lines.push('// fetch has no per-request switch for this; for a test server in Node, run with NODE_TLS_REJECT_UNAUTHORIZED=0 (never in production).');
  const headers = ir.headers.map(([k, v]) => `    ${js(k)}: ${js(v)},`);
  if (ir.basic) headers.push(`    "Authorization": "Basic " + btoa(${js(`${ir.basic.user}:${ir.basic.pass}`)}),`);
  let bodyLine: string | undefined;
  const b = ir.body;
  if (b.kind === 'text') bodyLine = `  body: ${js(b.text)},`;
  else if (b.kind === 'urlencoded') bodyLine = `  body: new URLSearchParams([\n${b.fields.map(([k, v]) => `    [${js(k)}, ${js(v)}],`).join('\n')}\n  ]),`;
  else if (b.kind === 'multipart') {
    const hasFile = b.fields.some((f) => f.type === 'file');
    if (hasFile) lines.unshift('import { openAsBlob } from "node:fs"; // Node 20+: file fields are read at run time');
    lines.push('const form = new FormData();');
    for (const f of b.fields) {
      if (f.type === 'file') {
        const opts = f.contentType ? `, { type: ${js(f.contentType)} }` : '';
        const name = f.fileName ?? f.value.trim().split(/[\\/]/).pop() ?? 'file';
        lines.push(`form.append(${js(f.name)}, await openAsBlob(${js(f.value.trim())}${opts}), ${js(name)});`);
      } else lines.push(`form.append(${js(f.name)}, ${js(f.value)});`);
    }
    bodyLine = '  body: form,';
  } else if (b.kind === 'file') {
    lines.unshift('import { readFile } from "node:fs/promises";');
    bodyLine = `  body: await readFile(${js(b.path)}),`;
  }
  lines.push(`const res = await fetch(${js(ir.url)}, {`, `  method: ${js(ir.method)},`);
  if (headers.length) lines.push('  headers: {', ...headers, '  },');
  if (bodyLine) lines.push(bodyLine);
  if (ir.noRedirects) lines.push('  redirect: "manual",');
  if (ir.timeoutMs !== undefined) lines.push(`  signal: AbortSignal.timeout(${ir.timeoutMs}),`);
  lines.push('});', 'console.log(res.status, await res.text());');
  return lines.join('\n') + '\n';
}

export function toPython(req: ApiRequest): string {
  const ir = toIr(req);
  const lines: string[] = [...notes(ir, '#')];
  if (ir.insecure) lines.push('import urllib3', 'urllib3.disable_warnings()  # verify=False below');
  lines.push('import requests', '');
  const args: string[] = [`    ${pyStr(ir.method)},`, `    ${pyStr(ir.url)},`];
  if (ir.headers.length) args.push(`    headers={\n${ir.headers.map(([k, v]) => `        ${pyStr(k)}: ${pyStr(v)},`).join('\n')}\n    },`);
  if (ir.basic) args.push(`    auth=(${pyStr(ir.basic.user)}, ${pyStr(ir.basic.pass)}),`);
  const b = ir.body;
  const opened: string[] = [];
  if (b.kind === 'text') args.push(`    data=${pyStr(b.text)}.encode("utf-8"),`);
  else if (b.kind === 'urlencoded') args.push(`    data=[\n${b.fields.map(([k, v]) => `        (${pyStr(k)}, ${pyStr(v)}),`).join('\n')}\n    ],`);
  else if (b.kind === 'multipart') {
    // Text fields as (None, value) tuples keep order and are sent without a filename.
    const parts = b.fields.map((f) => {
      if (f.type !== 'file') return `        (${pyStr(f.name)}, (None, ${pyStr(f.value)})),`;
      const v = `f${opened.length}`;
      opened.push(`open(${pyStr(f.value.trim())}, "rb")`);
      const name = f.fileName ?? f.value.trim().split(/[\\/]/).pop() ?? 'file';
      return `        (${pyStr(f.name)}, (${pyStr(name)}, ${v}${f.contentType ? `, ${pyStr(f.contentType)}` : ''})),`;
    });
    args.push(`    files=[\n${parts.join('\n')}\n    ],`);
  } else if (b.kind === 'file') {
    opened.push(`open(${pyStr(b.path)}, "rb")`);
    args.push('    data=f0,');
  }
  if (ir.insecure) args.push('    verify=False,');
  if (ir.noRedirects) args.push('    allow_redirects=False,');
  if (ir.timeoutMs !== undefined) args.push(`    timeout=${ir.timeoutMs / 1000},`);
  const call = ['res = requests.request(', ...args, ')', 'print(res.status_code, res.text)'];
  if (opened.length) {
    lines.push(`with ${opened.map((o, i) => `${o} as f${i}`).join(', ')}:`, ...call.map((l) => (l ? '    ' + l.replace(/\n/g, '\n    ') : l)));
  } else lines.push(...call);
  if (ir.maxRedirects !== undefined && !ir.noRedirects) lines.splice(lines.indexOf('import requests') + 1, 0, `# Plainwire follows at most ${ir.maxRedirects} redirect(s) for this request; use a requests.Session with max_redirects to match.`);
  return lines.join('\n') + '\n';
}

export function toGo(req: ApiRequest): string {
  const ir = toIr(req);
  const imports = new Set(['fmt', 'io', 'net/http']);
  const pre: string[] = [];
  let bodyExpr = 'nil';
  const b = ir.body;
  if (b.kind === 'text') {
    imports.add('strings');
    bodyExpr = `strings.NewReader(${goStr(b.text)})`;
  } else if (b.kind === 'urlencoded') {
    imports.add('net/url').add('strings');
    pre.push('form := url.Values{}');
    for (const [k, v] of b.fields) pre.push(`form.Add(${goStr(k)}, ${goStr(v)})`);
    bodyExpr = 'strings.NewReader(form.Encode())';
  } else if (b.kind === 'multipart') {
    imports.add('bytes').add('mime/multipart');
    pre.push('var buf bytes.Buffer', 'mw := multipart.NewWriter(&buf)');
    for (const f of b.fields) {
      if (f.type !== 'file') {
        pre.push(`if err := mw.WriteField(${goStr(f.name)}, ${goStr(f.value)}); err != nil {`, '\tpanic(err)', '}');
        continue;
      }
      imports.add('os').add('net/textproto');
      const name = f.fileName ?? f.value.trim().split(/[\\/]/).pop() ?? 'file';
      const ct = f.contentType ?? 'application/octet-stream';
      pre.push('{', `\tdata, err := os.ReadFile(${goStr(f.value.trim())})`, '\tif err != nil {', '\t\tpanic(err)', '\t}',
        '\th := textproto.MIMEHeader{}',
        `\th.Set("Content-Disposition", ${goStr(`form-data; name="${f.name.replace(/"/g, '\\"')}"; filename="${name.replace(/"/g, '\\"')}"`)})`,
        `\th.Set("Content-Type", ${goStr(ct)})`,
        '\tpart, err := mw.CreatePart(h)', '\tif err != nil {', '\t\tpanic(err)', '\t}', '\tif _, err := part.Write(data); err != nil {', '\t\tpanic(err)', '\t}', '}');
    }
    pre.push('if err := mw.Close(); err != nil {', '\tpanic(err)', '}');
    bodyExpr = '&buf';
  } else if (b.kind === 'file') {
    imports.add('bytes').add('os');
    pre.push(`data, err := os.ReadFile(${goStr(b.path)})`, 'if err != nil {', '\tpanic(err)', '}');
    bodyExpr = 'bytes.NewReader(data)';
  }
  const client: string[] = [];
  if (ir.insecure) {
    imports.add('crypto/tls');
    client.push('client.Transport = &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}} // WARNING: TLS verification OFF');
  }
  if (ir.timeoutMs !== undefined) {
    imports.add('time');
    client.push(`client.Timeout = ${ir.timeoutMs} * time.Millisecond`);
  }
  if (ir.noRedirects) client.push('client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }');
  else if (ir.maxRedirects !== undefined) {
    imports.add('errors');
    client.push('client.CheckRedirect = func(_ *http.Request, via []*http.Request) error {', `\tif len(via) > ${ir.maxRedirects} {`, '\t\treturn errors.New("too many redirects")', '\t}', '\treturn nil', '}');
  }
  const body: string[] = [...pre];
  body.push(`req, err := http.NewRequest(${goStr(ir.method)}, ${goStr(ir.url)}, ${bodyExpr})`, 'if err != nil {', '\tpanic(err)', '}');
  for (const [k, v] of ir.headers) body.push(`req.Header.Set(${goStr(k)}, ${goStr(v)})`);
  if (b.kind === 'multipart' && !ir.headers.some(([k]) => k.toLowerCase() === 'content-type')) body.push('req.Header.Set("Content-Type", mw.FormDataContentType())');
  if (ir.basic) body.push(`req.SetBasicAuth(${goStr(ir.basic.user)}, ${goStr(ir.basic.pass)})`);
  body.push('client := &http.Client{}', ...client);
  body.push('res, err := client.Do(req)', 'if err != nil {', '\tpanic(err)', '}', 'defer res.Body.Close()', 'out, err := io.ReadAll(res.Body)', 'if err != nil {', '\tpanic(err)', '}', 'fmt.Println(res.StatusCode, string(out))');
  const imp = [...imports].sort().map((i) => `\t"${i}"`).join('\n');
  return [...notes(ir, '//'), 'package main', '', `import (\n${imp}\n)`, '', 'func main() {', ...body.map((l) => '\t' + l), '}'].join('\n') + '\n';
}

export function toSnippet(req: ApiRequest, lang: SnippetLang): string {
  if (req.protocol === 'websocket') throw new Error('code snippets are not available for WebSocket requests yet');
  if (req.protocol === 'grpc') throw new Error('code snippets are not available for gRPC requests yet');
  if (req.protocol === 'socketio') throw new Error('code snippets are not available for Socket.IO requests yet');
  switch (lang) {
    case 'curl':
      return toCurl(req) + '\n';
    case 'fetch':
      return toFetch(req);
    case 'python':
      return toPython(req);
    case 'go':
      return toGo(req);
  }
}
