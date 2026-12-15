// Pure body helpers shared by the request builder and the webview body editor
// (bundled into dist/bodyEditor.js). No vscode or DOM imports.
import { XMLValidator } from 'fast-xml-parser';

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
 *
 * JSON.parse decides validity (after masking {{variables}}); the scanner only
 * supplies a readable message and position. So this never reports "valid" for
 * text JSON.parse rejects, and never reports an error for text it accepts.
 */
export function validateJson(text: string): BodyProblem | undefined {
  if (!text.trim()) return undefined;
  const masked = maskVars(text);
  try {
    JSON.parse(masked);
    return undefined;
  } catch (e) {
    const r = scanJson(masked);
    if (r) return { message: r.message, offset: r.offset, ...lineCol(text, r.offset) };
    const msg = (e as Error).message || 'Invalid JSON';
    const pos = /position (\d+)/.exec(msg);
    const offset = pos ? Math.min(Number(pos[1]), text.length) : 0;
    return { message: msg.replace(/^JSON\.parse: /, ''), offset, ...lineCol(text, offset) };
  }
}

/** Pretty-print JSON with 2-space indent. Throws on invalid JSON. Variables must be inside strings to format. */
export function formatJson(text: string): string {
  return JSON.stringify(JSON.parse(text), null, 2);
}

/**
 * Light XML pretty-printer: one element per line, 2-space indent. Text-only
 * elements stay on one line. CDATA, comments and processing instructions are
 * kept verbatim. Throws when the XML is not well-formed (like formatJson).
 */
export function formatXml(text: string): string {
  const bad = validateXml(text);
  if (bad) throw new Error(`Invalid XML at line ${bad.line}, column ${bad.column}: ${bad.message}`);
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

function offsetOf(text: string, line: number, column: number): number {
  let off = 0;
  for (let l = 1; l < line; l++) {
    const nl = text.indexOf('\n', off);
    if (nl < 0) return text.length;
    off = nl + 1;
  }
  return Math.min(text.length, off + Math.max(0, column - 1));
}

/** Innermost element still open at the end of the text (text already passed tag-matching). */
function unclosedTag(text: string): { name: string; offset: number } | undefined {
  const stack: { name: string; offset: number }[] = [];
  const re = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_:][\w.:-]*)(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>/g;
  for (const m of text.matchAll(re)) {
    if (!m[2]) continue;
    if (m[1] === '/') stack.pop();
    else if (m[3] !== '/') stack.push({ name: m[2], offset: m.index ?? 0 });
  }
  return stack.pop();
}

const XML_PREDEFINED = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

/**
 * XML well-formedness check. Returns undefined when well-formed or empty.
 *
 * fast-xml-parser's XMLValidator checks tags, nesting, attributes and
 * characters; on top of that: exactly one root element, no text outside it,
 * and only the five predefined entities (or character references) unless the
 * document has a DOCTYPE that may declare more. {{variables}} are plain text.
 */
export function validateXml(text: string): BodyProblem | undefined {
  if (!text.trim()) return undefined;
  const fail = (message: string, offset: number): BodyProblem => ({ message, offset, ...lineCol(text, offset) });
  const r = XMLValidator.validate(text, { allowBooleanAttributes: false });
  if (r !== true) {
    const { code, msg, line, col } = r.err;
    // "Invalid '[ "a", "b" ]' found." = tags left open at the end: name the innermost one.
    if (code === 'InvalidXml' && /^Invalid '\[/.test(msg)) {
      const open = unclosedTag(text);
      if (open) return fail(`<${open.name}> is never closed`, open.offset);
    }
    return { message: msg, offset: offsetOf(text, line, col), line, column: col };
  }
  // Top level: one root element, only whitespace/comments/PIs/DOCTYPE around it.
  const re = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^[>]|\[[\s\S]*?\])*>|<(\/?)[A-Za-z_:][\w.:-]*(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>|[^<]+/g;
  let depth = 0;
  let roots = 0;
  let doctype = false;
  for (const m of text.matchAll(re)) {
    const t = m[0];
    const off = m.index ?? 0;
    if (t.startsWith('<!DOCTYPE')) { doctype = true; continue; }
    if (t.startsWith('<!--') || t.startsWith('<?')) continue;
    if (t.startsWith('<![CDATA[')) { if (depth === 0) return fail('Text outside the root element', off); continue; }
    if (t.startsWith('<')) {
      if (m[1] === '/') { depth--; continue; }
      if (depth === 0 && ++roots > 1) return fail('More than one root element (XML allows exactly one)', off);
      if (m[2] !== '/') depth++;
      continue;
    }
    if (depth === 0 && t.trim()) return fail('Text outside the root element', off + (t.length - t.trimStart().length));
    if (!doctype) {
      for (const e of t.matchAll(/&([^;\s&<]*);?/g)) {
        const name = e[1];
        const ok = e[0].endsWith(';') && (XML_PREDEFINED.has(name) || /^#(?:\d+|x[0-9a-fA-F]+)$/.test(name));
        if (!ok) return fail(e[0].endsWith(';') ? `Undefined entity &${name};` : 'Bare & (write &amp;)', off + (e.index ?? 0));
      }
    }
  }
  if (roots === 0) return fail('No root element', 0);
  return undefined;
}
