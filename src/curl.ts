/**
 * cURL import/export. Pure string processing: nothing is ever executed,
 * no files are read (`@file` references are reported, not followed).
 *
 *   parseCurl(cmd)        -> { request, warnings }
 *   toCurl(req, maps?)    -> single POSIX-shell-safe command line
 */
import { buildRequest } from './http/build';
import { ApiRequest, FormField, HTTP_METHODS, HttpMethod, KeyValue, MAX_TIMEOUT_MS, newRequest } from './model/schema';
import { substitute, VarMap } from './model/variables';

export interface ParsedCurl {
  request: ApiRequest;
  warnings: string[];
}

export class CurlParseError extends Error {}

/* ------------------------------------------------------------------ */
/* Tokenizer: POSIX shell word splitting (no expansion, no execution). */
/* ------------------------------------------------------------------ */

const ANSI_C: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '?': '?' };

/** Split a shell command line into words. Handles '...', "...", $'...', \-escapes and \-newline continuations. */
export function tokenizeShell(input: string): string[] {
  const src = input.replace(/\r\n?/g, '\n');
  const out: string[] = [];
  let cur = '';
  let inWord = false;
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '\\') {
      const next = src[i + 1];
      if (next === undefined) {
        i++;
        continue;
      }
      if (next === '\n') {
        i += 2; // line continuation
        continue;
      }
      cur += next;
      inWord = true;
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) throw new CurlParseError('unterminated single quote');
      cur += src.slice(i + 1, end);
      inWord = true;
      i = end + 1;
      continue;
    }
    if (c === '$' && src[i + 1] === "'") {
      i += 2;
      let closed = false;
      while (i < n) {
        const d = src[i];
        if (d === "'") {
          closed = true;
          i++;
          break;
        }
        if (d === '\\' && i + 1 < n) {
          const e = src[i + 1];
          if (e in ANSI_C) {
            cur += ANSI_C[e];
            i += 2;
          } else if (e === 'x' && /^[0-9a-fA-F]{1,2}/.test(src.slice(i + 2))) {
            const h = /^[0-9a-fA-F]{1,2}/.exec(src.slice(i + 2))![0];
            cur += String.fromCharCode(parseInt(h, 16));
            i += 2 + h.length;
          } else if (e === 'u' && /^[0-9a-fA-F]{4}/.test(src.slice(i + 2))) {
            cur += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16));
            i += 6;
          } else {
            cur += '\\' + e;
            i += 2;
          }
          continue;
        }
        cur += d;
        i++;
      }
      if (!closed) throw new CurlParseError("unterminated $'...' quote");
      inWord = true;
      continue;
    }
    if (c === '"') {
      i++;
      let closed = false;
      while (i < n) {
        const d = src[i];
        if (d === '"') {
          closed = true;
          i++;
          break;
        }
        if (d === '\\' && i + 1 < n) {
          const e = src[i + 1];
          if (e === '\n') {
            i += 2;
            continue;
          }
          if (e === '"' || e === '\\' || e === '$' || e === '`') {
            cur += e;
            i += 2;
            continue;
          }
        }
        cur += d;
        i++;
      }
      if (!closed) throw new CurlParseError('unterminated double quote');
      inWord = true;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\n') {
      if (inWord) out.push(cur);
      cur = '';
      inWord = false;
      i++;
      continue;
    }
    cur += c;
    inWord = true;
    i++;
  }
  if (inWord) out.push(cur);
  return out;
}

/* ------------------------------------------------------------------ */
/* Option table                                                         */
/* ------------------------------------------------------------------ */

type Handler =
  | 'method' | 'header' | 'data' | 'data-raw' | 'data-binary' | 'data-urlencode' | 'json' | 'user' | 'url'
  | 'get' | 'form' | 'form-string' | 'head' | 'user-agent' | 'referer' | 'cookie' | 'insecure' | 'max-time'
  | 'ignore' | 'ignore-arg' | 'warn-arg';

interface Opt {
  h: Handler;
  arg: boolean;
}

const LONG: Record<string, Opt> = {
  request: { h: 'method', arg: true },
  header: { h: 'header', arg: true },
  data: { h: 'data', arg: true },
  'data-ascii': { h: 'data', arg: true },
  'data-raw': { h: 'data-raw', arg: true },
  'data-binary': { h: 'data-binary', arg: true },
  'data-urlencode': { h: 'data-urlencode', arg: true },
  json: { h: 'json', arg: true },
  user: { h: 'user', arg: true },
  url: { h: 'url', arg: true },
  get: { h: 'get', arg: false },
  form: { h: 'form', arg: true },
  'form-string': { h: 'form-string', arg: true },
  head: { h: 'head', arg: false },
  'user-agent': { h: 'user-agent', arg: true },
  referer: { h: 'referer', arg: true },
  cookie: { h: 'cookie', arg: true },
  insecure: { h: 'insecure', arg: false },
  // Ignored, no argument.
  silent: { h: 'ignore', arg: false },
  verbose: { h: 'ignore', arg: false },
  location: { h: 'ignore', arg: false },
  'location-trusted': { h: 'ignore', arg: false },
  compressed: { h: 'ignore', arg: false },
  include: { h: 'ignore', arg: false },
  'show-error': { h: 'ignore', arg: false },
  fail: { h: 'ignore', arg: false },
  'fail-with-body': { h: 'ignore', arg: false },
  'no-buffer': { h: 'ignore', arg: false },
  globoff: { h: 'ignore', arg: false },
  'http1.0': { h: 'ignore', arg: false },
  'http1.1': { h: 'ignore', arg: false },
  http2: { h: 'ignore', arg: false },
  'http2-prior-knowledge': { h: 'ignore', arg: false },
  http3: { h: 'ignore', arg: false },
  'progress-bar': { h: 'ignore', arg: false },
  'no-progress-meter': { h: 'ignore', arg: false },
  'path-as-is': { h: 'ignore', arg: false },
  'remote-name': { h: 'ignore', arg: false },
  ipv4: { h: 'ignore', arg: false },
  ipv6: { h: 'ignore', arg: false },
  'no-keepalive': { h: 'ignore', arg: false },
  // Ignored, with an argument.
  output: { h: 'ignore-arg', arg: true },
  'connect-timeout': { h: 'ignore-arg', arg: true },
  'max-time': { h: 'max-time', arg: true },
  retry: { h: 'ignore-arg', arg: true },
  'retry-delay': { h: 'ignore-arg', arg: true },
  'retry-max-time': { h: 'ignore-arg', arg: true },
  'write-out': { h: 'ignore-arg', arg: true },
  'max-redirs': { h: 'ignore-arg', arg: true },
  'limit-rate': { h: 'ignore-arg', arg: true },
  'dump-header': { h: 'ignore-arg', arg: true },
  'trace-ascii': { h: 'ignore-arg', arg: true },
  trace: { h: 'ignore-arg', arg: true },
  'cookie-jar': { h: 'ignore-arg', arg: true },
  // Ignored but worth telling the user about.
  proxy: { h: 'warn-arg', arg: true },
  'proxy-user': { h: 'warn-arg', arg: true },
  resolve: { h: 'warn-arg', arg: true },
  'connect-to': { h: 'warn-arg', arg: true },
  cacert: { h: 'warn-arg', arg: true },
  capath: { h: 'warn-arg', arg: true },
  cert: { h: 'warn-arg', arg: true },
  key: { h: 'warn-arg', arg: true },
  'cert-type': { h: 'warn-arg', arg: true },
  'upload-file': { h: 'warn-arg', arg: true },
  'unix-socket': { h: 'warn-arg', arg: true },
  config: { h: 'warn-arg', arg: true },
  'oauth2-bearer': { h: 'warn-arg', arg: true },
};

const SHORT: Record<string, string> = {
  X: 'request', H: 'header', d: 'data', u: 'user', G: 'get', F: 'form', I: 'head', A: 'user-agent', e: 'referer',
  b: 'cookie', k: 'insecure', s: 'silent', v: 'verbose', L: 'location', i: 'include', S: 'show-error', f: 'fail',
  N: 'no-buffer', g: 'globoff', '#': 'progress-bar', o: 'output', m: 'max-time', w: 'write-out', D: 'dump-header',
  c: 'cookie-jar', x: 'proxy', U: 'proxy-user', E: 'cert', T: 'upload-file', K: 'config', O: 'remote-name',
  '4': 'ipv4', '6': 'ipv6', '0': 'http1.0',
};

/* ------------------------------------------------------------------ */
/* Parser                                                               */
/* ------------------------------------------------------------------ */

function decodeQ(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

function splitQuery(q: string): KeyValue[] {
  return q
    .split('&')
    .filter((p) => p !== '')
    .map((p) => {
      const eq = p.indexOf('=');
      return eq < 0 ? { name: decodeQ(p), value: '' } : { name: decodeQ(p.slice(0, eq)), value: decodeQ(p.slice(eq + 1)) };
    });
}

function defaultName(method: string, url: string): string {
  const noScheme = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const s = `${method} ${noScheme}`.trim();
  return s.length > 80 ? s.slice(0, 77) + '...' : s || 'Imported from cURL';
}

interface DataPart {
  kind: 'data' | 'raw' | 'binary' | 'urlencode' | 'json';
  value: string;
}

/** Parse a curl command line into a request. Throws CurlParseError if it is not a usable curl command. */
export function parseCurl(cmd: string): ParsedCurl {
  const warnings: string[] = [];
  const warn = (m: string) => {
    if (!warnings.includes(m)) warnings.push(m);
  };
  let tokens = tokenizeShell(cmd.trim());
  // Allow a leading "$ " prompt and the curl binary (curl, curl.exe, /usr/bin/curl).
  if (tokens[0] === '$') tokens = tokens.slice(1);
  if (!tokens.length || !/(^|[\\/])curl(\.exe)?$/i.test(tokens[0])) throw new CurlParseError('not a curl command (must start with "curl")');
  tokens = tokens.slice(1);

  let method: string | undefined;
  let url: string | undefined;
  const headers: KeyValue[] = [];
  const data: DataPart[] = [];
  const form: FormField[] = [];
  let user: string | undefined;
  let getMode = false;
  let head = false;
  let endOfOpts = false;
  let insecure = false;
  let binaryFile: string | undefined;
  let maxTimeMs: number | undefined;

  const apply = (name: string, opt: Opt, value: string | undefined, shown: string) => {
    const v = value ?? '';
    switch (opt.h) {
      case 'method':
        method = v.toUpperCase();
        break;
      case 'header': {
        if (v.startsWith('@')) {
          warn(`${shown} ${v}: reading headers from a file is not supported; skipped.`);
          break;
        }
        const colon = v.indexOf(':');
        if (colon > 0) {
          const hv = v.slice(colon + 1).trim();
          if (hv === '') {
            warn(`${shown} "${v}": curl removes this header; skipped.`);
            break;
          }
          headers.push({ name: v.slice(0, colon).trim(), value: hv });
        } else if (v.endsWith(';')) {
          headers.push({ name: v.slice(0, -1).trim(), value: '' });
        } else warn(`${shown} "${v}": not a "Name: value" header; skipped.`);
        break;
      }
      case 'data':
      case 'data-binary':
        if (opt.h === 'data-binary' && v.startsWith('@') && v.length > 1 && v !== '@-') {
          if (binaryFile !== undefined) warn(`${shown} ${v}: only one file body is supported; skipped.`);
          else binaryFile = v.slice(1);
          break;
        }
        if (v.startsWith('@')) {
          warn(`${shown} ${v}: request body from a file is not supported (files are never read); body part skipped.`);
          break;
        }
        data.push({ kind: opt.h === 'data' ? 'data' : 'binary', value: v });
        break;
      case 'data-raw':
        data.push({ kind: 'raw', value: v });
        break;
      case 'data-urlencode':
        data.push({ kind: 'urlencode', value: v });
        break;
      case 'json':
        if (v.startsWith('@')) {
          warn(`${shown} ${v}: request body from a file is not supported (files are never read); body part skipped.`);
          break;
        }
        data.push({ kind: 'json', value: v });
        break;
      case 'user':
        user = v;
        break;
      case 'url':
        if (url !== undefined) warn(`Multiple URLs given; only the first (${url}) is imported.`);
        else url = v;
        break;
      case 'get':
        getMode = true;
        break;
      case 'head':
        head = true;
        break;
      case 'form':
      case 'form-string': {
        const eq = v.indexOf('=');
        if (eq <= 0) {
          warn(`${shown} "${v}": expected name=value; skipped.`);
          break;
        }
        const fname = v.slice(0, eq);
        let fval = v.slice(eq + 1);
        if (opt.h === 'form' && fval.startsWith('@')) {
          // File field: keep the path (the file is read only when the request is sent).
          const m = /^@("(?:[^"\\]|\\.)*"|[^;]*)((?:;[^;]*)*)$/.exec(fval);
          const rawPath = m ? m[1] : fval.slice(1);
          const p = rawPath.startsWith('"') ? rawPath.slice(1, -1).replace(/\\(.)/g, '$1') : rawPath;
          const ff: FormField = { name: fname, value: p, type: 'file' };
          for (const part of (m?.[2] ?? '').split(';').slice(1)) {
            const pe = part.indexOf('=');
            const k = part.slice(0, pe).trim().toLowerCase();
            const pv = part.slice(pe + 1).trim().replace(/^"(.*)"$/, '$1');
            if (k === 'type' && pv) ff.contentType = pv;
            else if (k === 'filename' && pv) ff.fileName = pv;
          }
          if (p === '-' || !p) warn(`${shown} ${fname}: reading a file from stdin is not supported; field skipped.`);
          else form.push(ff);
          break;
        }
        if (opt.h === 'form' && fval.startsWith('<')) {
          warn(`${shown} ${fname}: field value read from a file (<file) is not supported; field skipped.`);
          break;
        }
        if (opt.h === 'form') {
          // Drop curl's ";type=..."/";filename=..." suffixes on plain fields.
          const semi = fval.search(/;(type|filename|headers|encoder)=/);
          if (semi >= 0) fval = fval.slice(0, semi);
        }
        form.push({ name: fname, value: fval });
        break;
      }
      case 'user-agent':
        headers.push({ name: 'User-Agent', value: v });
        break;
      case 'referer':
        headers.push({ name: 'Referer', value: v.replace(/;auto$/, '') });
        break;
      case 'cookie':
        if (v.includes('=')) headers.push({ name: 'Cookie', value: v });
        else warn(`${shown} ${v}: reading cookies from a file is not supported; skipped.`);
        break;
      case 'insecure':
        insecure = true;
        warn(`${shown}: TLS certificate verification was disabled in the curl command; imported as settings.verifySsl = false (TLS verification OFF for this request, warned on every send). Turn it back on in the Settings tab if not needed.`);
        break;
      case 'max-time': {
        const sec = Number(v);
        if (Number.isFinite(sec) && sec > 0 && sec * 1000 <= MAX_TIMEOUT_MS) maxTimeMs = Math.max(1, Math.round(sec * 1000));
        else warn(`${shown} ${v}: not a usable timeout; ignored.`);
        break;
      }
      case 'ignore':
      case 'ignore-arg':
        break;
      case 'warn-arg':
        warn(`--${name} is not supported; ignored.`);
        break;
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (endOfOpts || !t.startsWith('-') || t === '-') {
      if (url === undefined) url = t;
      else warn(`Extra argument "${t}" ignored.`);
      continue;
    }
    if (t === '--') {
      endOfOpts = true;
      continue;
    }
    if (t.startsWith('--')) {
      let name = t.slice(2);
      let inline: string | undefined;
      const eq = name.indexOf('=');
      if (eq >= 0) {
        inline = name.slice(eq + 1);
        name = name.slice(0, eq);
      }
      if (name.startsWith('no-') && LONG[name.slice(3)] && !LONG[name]) continue; // --no-insecure etc.
      const opt = LONG[name];
      if (!opt) {
        warn(`Unknown option --${name} ignored.`);
        continue;
      }
      let value: string | undefined;
      if (opt.arg) {
        value = inline ?? tokens[++i];
        if (value === undefined) throw new CurlParseError(`option --${name} needs a value`);
      }
      apply(name, opt, value, `--${name}`);
      continue;
    }
    // Short option cluster: -sSL, -XPOST, -H'X: y', -sku user:pw
    for (let j = 1; j < t.length; j++) {
      const ch = t[j];
      const long = SHORT[ch];
      if (!long) {
        warn(`Unknown option -${ch} ignored.`);
        continue;
      }
      const opt = LONG[long];
      if (opt.arg) {
        let value = t.slice(j + 1);
        if (value === '') {
          value = tokens[++i];
          if (value === undefined) throw new CurlParseError(`option -${ch} needs a value`);
        }
        apply(long, opt, value, `-${ch}`);
        break;
      }
      apply(long, opt, undefined, `-${ch}`);
    }
  }

  if (url === undefined || url === '') throw new CurlParseError('no URL found in curl command');

  // Body assembly (curl joins -d parts with '&').
  const hasJson = data.some((d) => d.kind === 'json');
  const encodeUrlencode = (v: string): string => {
    const at = v.indexOf('@');
    const eqi = v.indexOf('=');
    if (at >= 0 && (eqi < 0 || at < eqi)) {
      // "@file" or "name@file": curl reads a file. We never read files.
      warn(`--data-urlencode ${v}: reading from a file is not supported; skipped.`);
      return '';
    }
    const eq = v.indexOf('=');
    if (eq < 0) return encodeURIComponent(v);
    if (eq === 0) return encodeURIComponent(v.slice(1));
    return `${v.slice(0, eq)}=${encodeURIComponent(v.slice(eq + 1))}`;
  };
  const dataParts = data
    .map((d) => (d.kind === 'urlencode' ? encodeUrlencode(d.value) : d.kind === 'data' ? d.value.replace(/[\r\n]/g, '') : d.value))
    .filter((p, idx) => p !== '' || data[idx].kind !== 'urlencode');
  const bodyText = hasJson ? data.map((d) => d.value).join('') : dataParts.join('&');

  // URL: split query string into params.
  let baseUrl = url;
  let params: KeyValue[] = [];
  const hashIdx = baseUrl.indexOf('#');
  if (hashIdx >= 0) baseUrl = baseUrl.slice(0, hashIdx);
  const q = baseUrl.indexOf('?');
  if (q >= 0) {
    params = splitQuery(baseUrl.slice(q + 1));
    baseUrl = baseUrl.slice(0, q);
  }

  if (getMode && data.length) {
    params.push(...splitQuery(dataParts.join('&')));
  }

  const hasBody = !getMode && (data.length > 0 || form.length > 0 || binaryFile !== undefined);
  if (!method) method = head ? 'HEAD' : getMode ? 'GET' : hasBody ? 'POST' : 'GET';
  if (!(HTTP_METHODS as readonly string[]).includes(method)) {
    warn(`Method ${method} is not supported; imported as GET.`);
    method = 'GET';
  }

  const req = newRequest(defaultName(method, baseUrl), method as HttpMethod, baseUrl);
  req.params = params;
  if (insecure || maxTimeMs !== undefined) {
    req.settings = {};
    if (insecure) req.settings.verifySsl = false;
    if (maxTimeMs !== undefined) req.settings.timeoutMs = maxTimeMs;
  }

  // Auth: -u user:pass -> basic; "Authorization: Bearer x" -> bearer.
  if (user !== undefined) {
    const c = user.indexOf(':');
    req.auth = c >= 0 ? { type: 'basic', username: user.slice(0, c), password: user.slice(c + 1) } : { type: 'basic', username: user, password: '' };
    if (c < 0) warn('-u without a password: curl would prompt for it; password left empty.');
  }
  const authIdx = headers.findIndex((h) => h.name.toLowerCase() === 'authorization' && /^Bearer\s+\S/i.test(h.value));
  if (authIdx >= 0 && req.auth.type === 'none') {
    req.auth = { type: 'bearer', token: headers[authIdx].value.replace(/^Bearer\s+/i, '') };
    headers.splice(authIdx, 1);
  }

  const ct = headers.find((h) => h.name.toLowerCase() === 'content-type')?.value.toLowerCase() ?? '';
  if (hasJson) {
    if (!headers.some((h) => h.name.toLowerCase() === 'accept')) headers.push({ name: 'Accept', value: 'application/json' });
    req.body = { type: 'json', content: bodyText };
  } else if (form.length && !getMode) {
    if (data.length) warn('Both -d and -F given (curl refuses this); only the -F fields were imported.');
    req.body = { type: 'form-data', form };
    // curl generates the multipart boundary; a hand-written multipart Content-Type would break it.
    const i = headers.findIndex((h) => h.name.toLowerCase() === 'content-type' && /multipart\/form-data/i.test(h.value) && !/boundary=/i.test(h.value));
    if (i >= 0) headers.splice(i, 1);
  } else if (binaryFile !== undefined && !getMode && !data.length) {
    req.body = { type: 'binary', file: binaryFile };
  } else if (data.length && !getMode) {
    if (binaryFile !== undefined) warn(`--data-binary @${binaryFile}: a file body cannot be combined with other -d parts; file skipped.`);
    if (ct.includes('json')) req.body = { type: 'json', content: bodyText };
    else if (ct.includes('xml')) req.body = { type: 'xml', content: bodyText };
    else if ((ct === '' || ct.includes('x-www-form-urlencoded')) && /^[^=&\s{[<]+=[^&]*(&[^=&]+=[^&]*)*$/.test(bodyText)) {
      req.body = { type: 'form-urlencoded', form: splitQuery(bodyText) };
    } else if (ct === '' && /^\s*[{[]/.test(bodyText)) {
      req.body = { type: 'json', content: bodyText };
      warn('Body looks like JSON but no Content-Type was given (curl would send application/x-www-form-urlencoded); imported as JSON.');
    } else {
      req.body = { type: 'text', content: bodyText };
      if (ct === '') headers.push({ name: 'Content-Type', value: 'application/x-www-form-urlencoded' });
    }
  }
  if (req.body.type === 'form-urlencoded' || req.body.type === 'json') {
    // These body types set their own Content-Type when missing; drop a redundant matching one.
    const i = headers.findIndex((h) => h.name.toLowerCase() === 'content-type');
    if (i >= 0 && ((req.body.type === 'json' && headers[i].value.trim().toLowerCase() === 'application/json') || (req.body.type === 'form-urlencoded' && headers[i].value.trim().toLowerCase() === 'application/x-www-form-urlencoded'))) {
      headers.splice(i, 1);
    }
  }
  req.headers = headers;
  if ((method === 'GET' || method === 'HEAD') && req.body.type !== 'none') warn(`A body was given with ${method}; it will not be sent.`);
  return { request: req, warnings };
}

/* ------------------------------------------------------------------ */
/* Export                                                               */
/* ------------------------------------------------------------------ */

/** Escape a value for curl's -F "double-quoted" syntax. */
function curlFormQuote(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** Quote one word for a POSIX shell. Always single-quoted; embedded ' becomes '\''. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Render a request as a curl command. With `maps`, {{vars}} are resolved
 * (secrets included - the caller decides whether that is appropriate);
 * without, placeholders are kept literally. Every argument is single-quoted,
 * so the output never expands variables, globs or command substitutions.
 * Uses --data-raw / --form-string so values starting with @ or < are never
 * treated as file references by curl.
 */
export function toCurl(req: ApiRequest, maps?: VarMap[]): string {
  if (req.protocol === 'websocket') throw new Error('cURL export is not available for WebSocket requests');
  if (req.protocol === 'grpc') throw new Error('cURL export is not available for gRPC requests (grpcurl is a separate tool)');
  if (req.protocol === 'socketio') throw new Error('cURL export is not available for Socket.IO requests');
  const b = buildRequest(req, maps ?? []);
  const parts: string[] = req.protocol === 'sse' ? ['curl', '-N'] : ['curl'];
  if (req.settings?.verifySsl === false) parts.push('--insecure');
  const csub = (x: string | undefined) => substitute(x ?? '', ...(maps ?? [])).text;
  const hasAuthHeader = b.headers.some(([k]) => k.toLowerCase() === 'authorization');
  if (!hasAuthHeader && req.auth.type === 'digest') parts.push('--digest', '-u', shellQuote(`${csub(req.auth.username)}:${csub(req.auth.password)}`));
  if (!hasAuthHeader && req.auth.type === 'awsv4') {
    parts.push('--aws-sigv4', shellQuote(`aws:amz:${csub(req.auth.region)}:${csub(req.auth.service)}`), '-u', shellQuote(`${csub(req.auth.accessKeyId)}:${csub(req.auth.secretAccessKey)}`));
    if (req.auth.sessionToken) parts.push('-H', shellQuote(`X-Amz-Security-Token: ${csub(req.auth.sessionToken)}`));
  }
  const cc = req.settings?.clientCert;
  if (cc) {
    if (cc.pfx) parts.push('--cert-type', 'P12', '--cert', shellQuote(cc.passphrase ? `${csub(cc.pfx)}:${csub(cc.passphrase)}` : csub(cc.pfx)));
    else if (cc.cert) {
      parts.push('--cert', shellQuote(csub(cc.cert)));
      if (cc.key) parts.push('--key', shellQuote(csub(cc.key)));
      if (cc.passphrase) parts.push('--pass', shellQuote(csub(cc.passphrase)));
    }
    if (cc.ca) parts.push('--cacert', shellQuote(csub(cc.ca)));
  }
  // No --location: curl -L forwards custom headers (API keys) to other hosts on redirect, which
  // Plainwire never does. The exported command does not follow redirects; add -L yourself if safe.
  if (req.settings?.timeoutMs !== undefined) parts.push('--max-time', String(req.settings.timeoutMs / 1000));
  if (req.method === 'HEAD') parts.push('--head');
  else if (req.method !== 'GET') parts.push('-X', req.method);
  // buildRequest prefixes scheme-less URLs with http://; don't do that to an unresolved "{{base}}/..." URL.
  let url = b.url;
  if (/^http:\/\/\{\{/.test(url) && !/^http:\/\//i.test(substitute(req.url.trim(), ...(maps ?? [])).text)) url = url.slice('http://'.length);
  parts.push('--url', shellQuote(url));
  let headers = b.headers;
  if (b.body instanceof FormData) headers = headers.filter(([k, v]) => !(k.toLowerCase() === 'content-type' && /multipart\/form-data/i.test(v)));
  for (const [k, v] of headers) parts.push('-H', shellQuote(`${k}: ${v}`));
  if (typeof b.body === 'string') {
    parts.push('--data-raw', shellQuote(b.body));
  } else if (b.body instanceof URLSearchParams) {
    parts.push('--data-raw', shellQuote(b.body.toString()));
  } else if (req.body.type === 'form-data' && req.method !== 'GET' && req.method !== 'HEAD') {
    // Walk the fields in order (file fields are not read here: they become @path references).
    const sub = (x: string) => substitute(x, ...(maps ?? [])).text;
    for (const f of (req.body.form ?? []).filter((x) => x.enabled !== false && x.name.trim() !== '')) {
      if (f.type === 'file') {
        let spec = `${sub(f.name)}=@"${curlFormQuote(sub(f.value).trim())}"`;
        if (f.contentType) spec += `;type=${sub(f.contentType)}`;
        if (f.fileName) spec += `;filename="${curlFormQuote(sub(f.fileName))}"`;
        parts.push('-F', shellQuote(spec));
      } else parts.push('--form-string', shellQuote(`${sub(f.name)}=${sub(f.value)}`));
    }
  } else if (req.body.type === 'binary' && req.method !== 'GET' && req.method !== 'HEAD') {
    parts.push('--data-binary', shellQuote('@' + substitute((req.body.file ?? '').trim(), ...(maps ?? [])).text));
  }
  return parts.join(' ');
}

/* ------------------------------------------------------------------ */
/* Secret scrubbing for imported curl commands.                        */
/* Mirrors the rules of importers/writer.ts scrubRequest (kept local so */
/* the importers module is not coupled to curl).                        */
/* ------------------------------------------------------------------ */

const SECRET_HEADERS = /^(authorization|proxy-authorization|x-api-key|api-key|apikey|x-auth-token|cookie|x-access-token)$/i;
const isTemplate = (s: string) => /\{\{[^}]+\}\}/.test(s);

function envKey(...parts: string[]): string {
  return (
    parts
      .join('_')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'SECRET'
  );
}

/**
 * Replace literal secrets (bearer token, basic password, secret-looking
 * headers) with {{VARS}} in place. Returns the extracted values, keyed by
 * variable name, for the caller to store in a .env file. `taken` holds
 * variable names that already exist (e.g. in .env) so keys never collide.
 */
export function scrubCurlSecrets(req: ApiRequest, taken: Iterable<string> = []): VarMap {
  const vars: VarMap = {};
  const used = new Set(taken);
  const byValue = new Map<string, string>();
  const hint = envKey('CURL', req.name);
  const stash = (what: string, value: string): string => {
    if (!value || isTemplate(value)) return value;
    let key = byValue.get(value);
    if (!key) {
      const base = envKey(hint, what);
      key = base;
      let n = 2;
      while (used.has(key)) key = `${base}_${n++}`;
      used.add(key);
      vars[key] = value;
      byValue.set(value, key);
    }
    return `{{${key}}}`;
  };
  if (req.auth.type === 'bearer') req.auth.token = stash('token', req.auth.token);
  if (req.auth.type === 'basic') req.auth.password = stash('password', req.auth.password);
  for (const h of req.headers) {
    if (SECRET_HEADERS.test(h.name) && h.value && !isTemplate(h.value)) {
      const m = /^(Bearer|Basic|Token|Digest)\s+(.+)$/i.exec(h.value);
      h.value = m ? `${m[1]} ${stash(h.name, m[2])}` : stash(h.name, h.value);
    }
  }
  return vars;
}
