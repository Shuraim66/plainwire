/**
 * Conversion of Thunder Client tests and simple Postman test scripts into declarative
 * `expect` checks (docs/SCHEMA_PRELAUNCH.md section 2). Scripts are NEVER executed: they are
 * matched statement by statement against a small set of known, side-effect-free patterns.
 * Anything not recognized is reported back so the importer can warn about it.
 */
import { Assertion, JSON_TYPES, parseJsonPath, RequestExpect } from '../model/schema';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const s = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : String(v));

/** Accumulates checks for one request. */
export class ExpectBuilder {
  status?: number;
  maxTimeMs?: number;
  readonly assertions: Assertion[] = [];

  add(a: Assertion): void {
    this.assertions.push(a);
  }

  /** Merge into an existing expect (existing status wins only when we found none). */
  apply(prev: RequestExpect | undefined): RequestExpect | undefined {
    const e: RequestExpect = { ...(prev ?? {}) };
    if (this.status !== undefined) e.status = this.status;
    if (this.maxTimeMs !== undefined) e.maxTimeMs = e.maxTimeMs !== undefined ? Math.min(e.maxTimeMs, this.maxTimeMs) : this.maxTimeMs;
    if (this.assertions.length) e.assertions = [...(e.assertions ?? []), ...this.assertions];
    return e.status === undefined && e.maxTimeMs === undefined && !e.assertions?.length ? prev : e;
  }
}

/** A JSON path is usable when it parses and does not use `.length` (array length in JS, a key in our syntax). */
function okPath(p: string): boolean {
  const segs = parseJsonPath(p);
  return !!segs && !segs.includes('length');
}

/**
 * Thunder test values are always strings. Numbers/booleans/null are compared as typed JSON
 * values (the common intent: `json.id equal 42`); anything else stays a string.
 */
export function thunderLiteral(v: unknown): unknown {
  const t = s(v).trim();
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(t)) return Number(t);
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t === 'null') return null;
  return s(v);
}

/** `json.a.b[0]` / `json["x"]` / `json` -> `$.a.b[0]`; null when not convertible. */
export function thunderJsonPath(custom: unknown): string | null {
  const c = s(custom).trim();
  if (!/^json(?![A-Za-z0-9_$])/.test(c)) return null;
  const p = '$' + c.slice(4);
  return okPath(p) ? p : null;
}

const HEADER_TESTS: Record<string, string> = {
  'content-type': 'content-type',
  'content-length': 'content-length',
  'content-encoding': 'content-encoding',
};

/** Short, non-secret description of a Thunder test for warnings. */
export function describeThunderTest(t: Any): string {
  const custom = s(t?.custom).trim();
  return `${s(t?.type) || '?'}${custom ? ` ${custom}` : ''} ${s(t?.action) || '?'}`.trim();
}

/**
 * Convert one Thunder test entry. Returns false when it cannot be represented faithfully
 * (caller warns). See docs/THUNDER_FORMAT.md for the test types / actions.
 */
export function convertThunderTest(t: Any, out: ExpectBuilder): boolean {
  if (!t || typeof t !== 'object') return false;
  const type = s(t.type);
  const action = s(t.action);
  const raw = s(t.value);
  const val = raw.trim();
  switch (type) {
    case 'res-code':
      if ((action === 'equal' || !action) && /^\d{3}$/.test(val)) {
        out.status = Number(val);
        return true;
      }
      return false;
    case 'res-time': {
      if (!/^\d+$/.test(val)) return false;
      const n = Number(val);
      if (action === '<=' && n > 0) out.maxTimeMs = n;
      else if (action === '<' && n > 1) out.maxTimeMs = n - 1;
      else return false;
      return true;
    }
    case 'res-body':
      if (action === 'contains' && raw) out.add({ source: 'body', op: 'contains', value: raw });
      else if (action === 'notcontains' && raw) out.add({ source: 'body', op: 'notContains', value: raw });
      else if (action === 'isjson' && (val === 'true' || val === '')) out.add({ source: 'json', path: '$', op: 'exists' });
      else return false;
      return true;
    case 'Content-Type':
    case 'Content-Length':
    case 'Content-Encoding':
    case 'custom-header': {
      const name = type === 'custom-header' ? s(t.custom).trim() : HEADER_TESTS[type.toLowerCase()];
      if (!name) return false;
      if (action === 'equal') out.add({ source: 'header', name, op: 'equals', value: raw });
      else if (action === 'contains' && raw) out.add({ source: 'header', name, op: 'contains', value: raw });
      else return false;
      return true;
    }
    case 'json-query': {
      const path = thunderJsonPath(t.custom);
      if (!path) return false;
      if (action === 'equal') out.add({ source: 'json', path, op: 'equals', value: thunderLiteral(raw) });
      else if (action === 'notequal') out.add({ source: 'json', path, op: 'notEquals', value: thunderLiteral(raw) });
      else if (action === 'contains' && raw) out.add({ source: 'json', path, op: 'contains', value: raw });
      else if (action === 'istype' && (JSON_TYPES as readonly string[]).includes(val)) out.add({ source: 'json', path, op: 'type', value: val });
      else return false;
      return true;
    }
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Postman test scripts (static pattern matching only; never evaluated).

const STR = String.raw`(?:'[^'\\\n]*'|"[^"\\\n]*"|\x60[^\x60\\$\n]*\x60)`;
const NUM = String.raw`-?(?:0|[1-9]\d*)(?:\.\d+)?`;
const LIT = String.raw`(${STR}|${NUM}|true|false|null)`;
const ACCESSOR = String.raw`((?:\.[A-Za-z_$][\w$]*|\[\d+\]|\[${STR}\])*)`;

function unquote(q: string): string {
  return q.slice(1, -1);
}

function literal(x: string): unknown {
  if (/^['"`]/.test(x)) return unquote(x);
  if (x === 'true') return true;
  if (x === 'false') return false;
  if (x === 'null') return null;
  return Number(x);
}

/** `.a[0]['b c']` -> `$.a[0]["b c"]` (null when invalid or uses .length). */
function accessorToPath(acc: string): string | null {
  let p = '$';
  const re = new RegExp(String.raw`\.([A-Za-z_$][\w$]*)|\[(\d+)\]|\[(${STR})\]`, 'g');
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(acc))) {
    if (m.index !== consumed) return null;
    consumed = m.index + m[0].length;
    if (m[1] !== undefined) p += /^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(m[1]) ? `.${m[1]}` : `[${JSON.stringify(m[1])}]`;
    else if (m[2] !== undefined) p += `[${m[2]}]`;
    else p += `[${JSON.stringify(unquote(m[3]))}]`;
  }
  if (consumed !== acc.length) return null;
  return okPath(p) ? p : null;
}

export interface ScriptConversion {
  /** Statements recognized and converted to checks. */
  converted: number;
  /** Statements that are not checks we can represent (variables, logging, other asserts...). */
  leftover: number;
  /** True when the script uses control flow, so no statement was converted. */
  unsafe: boolean;
  /** The statements that were not converted (for tests and diagnostics; may contain script text). */
  leftoverStatements: string[];
}

/** Strip comments outside string literals (best effort; anything odd just fails to match later). */
function stripComments(code: string): string {
  let out = '';
  let q: string | null = null;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (q) {
      out += c;
      if (c === '\\') {
        out += code[++i] ?? '';
      } else if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      q = c;
      out += c;
    } else if (c === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end < 0 ? code.length : end + 1;
      out += ' ';
    } else out += c;
  }
  return out;
}

const CONTROL_FLOW = /\b(if|else|for|while|do|switch|case|try|catch|finally|return|throw|await|async|new|eval|Function|setTimeout|forEach|map|filter|some|every|_\.)\b|\?\s*[^:]*:|&&|\|\|/;

/**
 * Convert the recognized statements of a Postman *test* script into `out`.
 * Recognized (each must be a whole statement, optionally inside a `pm.test(name, fn)` wrapper):
 *  - pm.response.to.have.status(N), pm.expect(pm.response.code).to.eql(N), legacy responseCode.code === N
 *  - pm.response.to.have.header('X'[, 'v']) (also to.be.header), pm.expect(pm.response.headers.get('X')).to.include/eql('v')
 *  - pm.expect(pm.response.responseTime).to.be.below(N) / .to.be.at.most(N)
 *  - pm.expect(pm.response.text()).to.include('x') / .to.not.include('x')
 *  - pm.expect(<json>.a.b).to.eql/equal/not.eql/include/be.a('type')/be.true/be.false/be.null/be.undefined/not.be.undefined (literal)
 *    where <json> is pm.response.json() or a variable assigned from it.
 */
export function convertPostmanTestScript(code: string, out: ExpectBuilder): ScriptConversion {
  const res: ScriptConversion = { converted: 0, leftover: 0, unsafe: false, leftoverStatements: [] };
  const src = stripComments(code);
  // Remove string literal contents before the control-flow scan so test names do not trigger it.
  const bare = src.replace(new RegExp(STR, 'g'), '""');
  if (CONTROL_FLOW.test(bare)) {
    res.unsafe = true;
    return res;
  }
  // Unwrap pm.test("name", function () { ... }) / pm.test("name", () => ...) wrappers.
  const unwrapped = src
    .replace(new RegExp(String.raw`pm\.test\(\s*${STR}\s*,\s*(?:function\s*\(\s*\)|\(\s*\)\s*=>)\s*\{?`, 'g'), '\n')
    .replace(/\}\s*\)\s*;?/g, '\n');
  const stmts = unwrapped
    .split(/;|\n/)
    .map((x) => x.trim())
    .map((x) => {
      // Drop unbalanced trailing ")" left by a one-line arrow wrapper.
      while (x.endsWith(')') && (x.match(/\(/g)?.length ?? 0) < (x.match(/\)/g)?.length ?? 0)) x = x.slice(0, -1).trim();
      return x;
    })
    .filter((x) => x && !/^[{}()]+$/.test(x));

  const jsonVars = new Set<string>();
  const decl = /^(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:pm\.response\.json\(\)|JSON\.parse\(\s*responseBody\s*\))$/;
  for (const st of stmts) {
    const d = decl.exec(st);
    if (d) jsonVars.add(d[1]);
  }
  const jsonRoot = String.raw`(?:pm\.response\.json\(\)${jsonVars.size ? '|' + [...jsonVars].map((v) => v.replace(/\$/g, '\\$')).join('|') : ''})`;
  const R = (body: string) => new RegExp(`^${body}$`);
  const pats: [RegExp, (m: RegExpExecArray) => boolean][] = [
    [R(String.raw`pm\.response\.to\.have\.status\((\d{3})\)`), (m) => ((out.status = Number(m[1])), true)],
    [R(String.raw`pm\.expect\(\s*pm\.response\.(?:code|status)\s*\)\.to\.(?:eql|equal|eq|equals|be\.equal)\((\d{3})\)`), (m) => ((out.status = Number(m[1])), true)],
    [R(String.raw`tests\[${STR}\]\s*=\s*responseCode\.code\s*===?\s*(\d{3})`), (m) => ((out.status = Number(m[1])), true)],
    [R(String.raw`pm\.response\.to\.(?:have|be)\.header\((${STR})\)`), (m) => (out.add({ source: 'header', name: unquote(m[1]), op: 'exists' }), true)],
    [R(String.raw`pm\.response\.to\.(?:have|be)\.header\((${STR})\s*,\s*(${STR})\)`), (m) => (out.add({ source: 'header', name: unquote(m[1]), op: 'equals', value: unquote(m[2]) }), true)],
    [
      R(String.raw`pm\.expect\(\s*pm\.response\.headers\.get\((${STR})\)\s*\)\.to\.(include|contain|eql|equal)\((${STR})\)`),
      (m) => (out.add({ source: 'header', name: unquote(m[1]), op: m[2] === 'include' || m[2] === 'contain' ? 'contains' : 'equals', value: unquote(m[3]) }), true),
    ],
    [
      R(String.raw`pm\.expect\(\s*pm\.response\.responseTime\s*\)\.to\.be\.(below|lessThan|at\.most|most)\((\d+)\)`),
      (m) => {
        const n = Number(m[2]) - (m[1] === 'below' || m[1] === 'lessThan' ? 1 : 0);
        if (n < 1) return false;
        out.maxTimeMs = out.maxTimeMs !== undefined ? Math.min(out.maxTimeMs, n) : n;
        return true;
      },
    ],
    [
      R(String.raw`pm\.expect\(\s*pm\.response\.text\(\)\s*\)\.to\.(not\.)?(?:include|contain)\((${STR})\)`),
      (m) => (out.add({ source: 'body', op: m[1] ? 'notContains' : 'contains', value: unquote(m[2]) }), true),
    ],
    [
      R(String.raw`pm\.expect\(\s*${jsonRoot}${ACCESSOR}\s*\)\.to\.(not\.)?(?:eql|equal|eq|equals|deep\.equal|be\.equal)\(${LIT}\)`),
      (m) => jsonCheck(m[1], m[2] ? 'notEquals' : 'equals', literal(m[3])),
    ],
    [
      R(String.raw`pm\.expect\(\s*${jsonRoot}${ACCESSOR}\s*\)\.to\.(?:include|contain)\(${LIT}\)`),
      (m) => jsonCheck(m[1], 'contains', literal(m[2])),
    ],
    [
      R(String.raw`pm\.expect\(\s*${jsonRoot}${ACCESSOR}\s*\)\.to\.be\.an?\((${STR})\)`),
      (m) => (JSON_TYPES as readonly string[]).includes(unquote(m[2])) && jsonCheck(m[1], 'type', unquote(m[2])),
    ],
    [R(String.raw`pm\.expect\(\s*${jsonRoot}${ACCESSOR}\s*\)\.to\.be\.(true|false|null)`), (m) => jsonCheck(m[1], 'equals', literal(m[2]))],
    [R(String.raw`pm\.expect\(\s*${jsonRoot}${ACCESSOR}\s*\)\.to\.(?:not\.be\.undefined|not\.(?:eql|equal)\(undefined\))`), (m) => jsonCheck(m[1], 'exists')],
    // JSON has no undefined values: "undefined" means the key is absent.
    [R(String.raw`pm\.expect\(\s*${jsonRoot}${ACCESSOR}\s*\)\.to\.(?:be\.undefined|(?:eql|equal)\(undefined\))`), (m) => jsonCheck(m[1], 'notExists')],
  ];
  function jsonCheck(acc: string, op: string, value?: unknown): boolean {
    const path = accessorToPath(acc);
    if (!path) return false;
    const a: Assertion = { source: 'json', path, op };
    if (op !== 'exists' && op !== 'notExists') a.value = value;
    out.add(a);
    return true;
  }

  for (const st of stmts) {
    if (decl.test(st)) continue;
    let ok = false;
    for (const [re, fn] of pats) {
      const m = re.exec(st);
      if (m) {
        ok = fn(m);
        break;
      }
    }
    if (ok) res.converted++;
    else {
      res.leftover++;
      res.leftoverStatements.push(st);
    }
  }
  return res;
}
