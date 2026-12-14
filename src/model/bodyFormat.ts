// Pure body helpers shared by the request builder and the webview body editor
// (bundled into dist/bodyEditor.js). No vscode or DOM imports.

export type BodyMode = 'none' | 'json' | 'text' | 'xml' | 'form-urlencoded' | 'form-data' | 'graphql' | 'binary';

/** Content-Type Plainwire sends for a body mode when the request has no explicit Content-Type header. */
export function contentTypeFor(mode: string): string | undefined {
  switch (mode) {
    case 'json':
    case 'graphql':
      return 'application/json';
    case 'text':
      return 'text/plain';
    case 'xml':
      return 'application/xml';
    case 'form-urlencoded':
      return 'application/x-www-form-urlencoded;charset=UTF-8';
    case 'form-data':
      return 'multipart/form-data; boundary=<generated>';
    case 'binary':
      return 'application/octet-stream';
    default:
      return undefined;
  }
}

/** Editor language for a body mode. */
export function languageFor(mode: string): 'json' | 'xml' | 'graphql' | 'text' {
  if (mode === 'json') return 'json';
  if (mode === 'xml') return 'xml';
  if (mode === 'graphql') return 'graphql';
  return 'text';
}

export interface BodyProblem {
  message: string;
  offset: number;
  line: number;
  column: number;
}

// Mirror of src/model/varTokens.ts VAR_RE.
const VAR_RE = /\{\{\s*([A-Za-z0-9_.$-]+)\s*\}\}/g;

/** Replace each {{var}} with a same-length JSON-safe stand-in ("0" + spaces) so offsets are preserved. */
export function maskVars(text: string): string {
  return text.replace(VAR_RE, (m) => '0' + ' '.repeat(m.length - 1));
}

function lineCol(text: string, offset: number): { line: number; column: number } {
  const o = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let last = -1;
  for (let i = 0; i < o; i++) if (text.charCodeAt(i) === 10) { line++; last = i; }
  return { line, column: o - last };
}

/** Find the offset and reason of the first JSON syntax error, or undefined if valid. */
function scanJson(s: string): { offset: number; message: string } | undefined {
  let i = 0;
  const ws = () => { while (i < s.length && ' \t\n\r'.includes(s[i])) i++; };
  const fail = (message: string): never => { throw { offset: i, message }; };
  const what = () => (i >= s.length ? 'Unexpected end of JSON' : `Unexpected ${JSON.stringify(s[i])}`);
  const str = () => {
    i++;
    while (i < s.length && s[i] !== '"') {
      if (s[i] === '\\') {
        i++;
        if (s[i] === 'u') { if (!/^[0-9a-fA-F]{4}$/.test(s.slice(i + 1, i + 5))) fail('Bad \\u escape'); i += 5; continue; }
        if (!'"\\/bfnrt'.includes(s[i] ?? 'x')) fail('Bad escape in string');
      } else if (s.charCodeAt(i) < 0x20) fail('Control character in string (escape newlines as \\n)');
      i++;
    }
    if (i >= s.length) fail('Unterminated string');
    i++;
  };
  const value = (): void => {
    ws();
    const c = s[i];
    if (c === '{') {
      i++; ws();
      if (s[i] === '}') { i++; return; }
      for (;;) {
        ws();
        if (s[i] !== '"') fail(s[i] === '}' ? 'Trailing comma before }' : `${what()}, expected a "quoted" property name`);
        str(); ws();
        if (s[i] !== ':') fail(`${what()}, expected :`);
        i++; value(); ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === '}') { i++; return; }
        fail(`${what()}, expected , or }`);
      }
    }
    if (c === '[') {
      i++; ws();
      if (s[i] === ']') { i++; return; }
      for (;;) {
        ws();
        if (s[i] === ']') fail('Trailing comma before ]');
        value(); ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === ']') { i++; return; }
        fail(`${what()}, expected , or ]`);
      }
    }
    if (c === '"') return str();
    const m = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(s.slice(i));
    if (!m) fail(`${what()}, expected a value`);
    i += m![0].length;
  };
  try {
    value(); ws();
    if (i < s.length) fail(`${what()} after the JSON value`);
    return undefined;
  } catch (e) {
    if (e && typeof e === 'object' && 'offset' in e) return e as { offset: number; message: string };
    throw e;
  }
}

/**
 * Validate a JSON body. Unquoted {{variables}} are allowed (they are substituted
 * before sending). Returns undefined when valid or empty.
 */
export function validateJson(text: string): BodyProblem | undefined {
  if (!text.trim()) return undefined;
  const r = scanJson(maskVars(text));
  if (!r) return undefined;
  return { message: r.message, offset: r.offset, ...lineCol(text, r.offset) };
}

/** Pretty-print JSON with 2-space indent. Throws on invalid JSON. Variables must be inside strings to format. */
export function formatJson(text: string): string {
  return JSON.stringify(JSON.parse(text), null, 2);
}

/**
 * Light XML pretty-printer: one element per line, 2-space indent. Text-only
 * elements stay on one line. CDATA, comments and processing instructions are
 * kept verbatim. Not a validator.
 */
export function formatXml(text: string): string {
  const tokens = text.replace(/>\s+</g, '><').trim().match(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<[^>]+>|[^<]+/g) ?? [];
  const out: string[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const pad = '  '.repeat(depth);
    if (/^<\//.test(t)) {
      depth = Math.max(0, depth - 1);
      out.push('  '.repeat(depth) + t);
    } else if (/^<[^!?][^>]*[^/]>$|^<[A-Za-z]>$/.test(t)) {
      // open tag: inline "<a>text</a>"
      const next = tokens[i + 1];
      const close = tokens[i + 2];
      if (next !== undefined && !next.startsWith('<') && close !== undefined && /^<\//.test(close)) {
        out.push(pad + t + next.trim() + close);
        i += 2;
      } else {
        out.push(pad + t);
        depth++;
      }
    } else {
      out.push(pad + t.trim());
    }
  }
  return out.join('\n');
}

/** Basic XML well-formedness check (tag balance). Returns undefined when it looks fine. */
export function validateXml(text: string): BodyProblem | undefined {
  if (!text.trim()) return undefined;
  const re = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/?([A-Za-z_][\w.:-]*)[^>]*?(\/?)>/g;
  const stack: { name: string; offset: number }[] = [];
  for (const m of text.matchAll(re)) {
    const name = m[1];
    if (!name) continue;
    const off = m.index ?? 0;
    if (m[0].startsWith('</')) {
      const top = stack.pop();
      if (!top || top.name !== name) {
        const message = top ? `Closing </${name}> does not match <${top.name}>` : `Unexpected closing </${name}>`;
        return { message, offset: off, ...lineCol(text, off) };
      }
    } else if (m[2] !== '/') stack.push({ name, offset: off });
  }
  const open = stack.pop();
  if (open) return { message: `<${open.name}> is never closed`, offset: open.offset, ...lineCol(text, open.offset) };
  return undefined;
}
