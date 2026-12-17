/**
 * Pre/post-request scripts (docs/SCRIPTING.md). Runs user JS with a small
 * pw.* API (Postman pm.* basics).
 *
 * ISOLATION, HONESTLY: this uses node:vm. vm is NOT a security boundary
 * (Node documents this); a V8 bug or a leaked host object could let code
 * escape. Mitigations here:
 *  - No host object ever enters the context. Inputs cross as ONE JSON string
 *    that is parsed inside the context; outputs leave as ONE JSON string.
 *    The whole pw API is defined by source code evaluated in the context, so
 *    every function a script can reach belongs to the context's own realm
 *    (no host Function constructor, no process, no require, no import).
 *  - codeGeneration { strings: false, wasm: false }: eval/new Function throw.
 *  - Context intrinsics are frozen before user code runs.
 *  - Timeout (default 1000 ms) with microtaskMode 'afterEvaluate', so sync
 *    loops and promise-job loops are both stopped.
 *  - Scripts are synchronous: there is no setTimeout, fetch or I/O.
 * Treat scripts like any code in the repo: only run collections you trust.
 */
import * as vm from 'node:vm';

export const DEFAULT_SCRIPT_TIMEOUT_MS = 1000;
export const MAX_SCRIPT_LENGTH = 100_000;
const MAX_LOG_LINES = 200;
const MAX_LOG_LEN = 2000;

export interface ScriptInput {
  phase: 'pre' | 'post';
  /** Merged variables visible to the script (highest precedence first already applied). */
  vars: Record<string, string>;
  request: { method: string; url: string; headers: [string, string][]; body: string };
  response?: { status: number; statusText: string; timeMs: number; headers: [string, string][]; body: string };
}

export interface ScriptTest { name: string; passed: boolean; error?: string }

export interface ScriptResult {
  ok: boolean;
  /** Error message when the script threw or timed out (unredacted; callers redact). */
  error?: string;
  /** Variables set by the script (name -> value). */
  set: Record<string, string>;
  /** Variables unset by the script. */
  unset: string[];
  tests: ScriptTest[];
  logs: string[];
}

/** Defined inside the context. Must not reference anything from the host. */
const PRELUDE = String.raw`
(function () {
  'use strict';
  const input = JSON.parse(__pwInput);
  const out = { set: {}, unset: [], tests: [], logs: [] };
  const vars = Object.assign(Object.create(null), input.vars);
  const str = (v) => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
  const okName = (n) => typeof n === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/.test(n) && n !== '__proto__' && n !== 'constructor' && n !== 'prototype';
  const store = {
    get: (n) => (Object.prototype.hasOwnProperty.call(vars, n) ? vars[n] : undefined),
    has: (n) => Object.prototype.hasOwnProperty.call(vars, n),
    set: (n, v) => {
      if (!okName(n)) throw new Error('invalid variable name: ' + String(n));
      vars[n] = str(v); out.set[n] = vars[n];
      const i = out.unset.indexOf(n); if (i >= 0) out.unset.splice(i, 1);
    },
    unset: (n) => { delete vars[n]; delete out.set[n]; if (!out.unset.includes(n)) out.unset.push(n); },
    toObject: () => Object.assign({}, vars),
  };
  const headerList = (list) => ({
    get: (n) => { const l = String(n).toLowerCase(); const h = list.find((x) => x[0].toLowerCase() === l); return h ? h[1] : undefined; },
    has: (n) => { const l = String(n).toLowerCase(); return list.some((x) => x[0].toLowerCase() === l); },
    toObject: () => { const o = {}; for (const [k, v] of list) o[k] = v; return o; },
  });
  const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const show = (v) => { try { const s = typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v); return s === undefined ? String(v) : s.length > 120 ? s.slice(0, 120) + '...' : s; } catch (e) { return String(v); } };
  function expect(actual) {
    let neg = false;
    // "expected 200 to equal "200"" reads like a bug in the checker: say the types differ.
    const typeHint = (v) => (!neg && typeof actual !== typeof v && (typeof actual === 'number' || typeof v === 'number') && String(actual) === String(v) ? ' (one is a number and the other a string)' : '');
    const check = (cond, msg) => { if (neg ? cond : !cond) throw new Error('expected ' + show(actual) + (neg ? ' not ' : ' ') + msg); return chain; };
    const chain = {
      equal: (v) => check(actual === v, 'to equal ' + show(v) + typeHint(v)),
      eql: (v) => check(deepEq(actual, v), 'to deeply equal ' + show(v) + typeHint(v)),
      include: (v) => check(typeof actual === 'string' || Array.isArray(actual) ? actual.includes(v) : actual && typeof actual === 'object' && typeof v === 'object' ? Object.keys(v).every((k) => deepEq(actual[k], v[k])) : false, 'to include ' + show(v)),
      property: (...a) => check(actual !== null && actual !== undefined && Object.prototype.hasOwnProperty.call(Object(actual), a[0]) && (a.length < 2 || deepEq(actual[a[0]], a[1])), 'to have property ' + show(a[0])),
      above: (v) => check(actual > v, 'to be above ' + show(v)),
      below: (v) => check(actual < v, 'to be below ' + show(v)),
      least: (v) => check(actual >= v, 'to be at least ' + show(v)),
      most: (v) => check(actual <= v, 'to be at most ' + show(v)),
      a: (t) => check((Array.isArray(actual) ? 'array' : actual === null ? 'null' : typeof actual) === String(t).toLowerCase(), 'to be a ' + t),
      lengthOf: (n) => check(actual !== null && actual !== undefined && actual.length === n, 'to have length ' + n),
      match: (re) => check(re instanceof RegExp && re.test(String(actual)), 'to match ' + String(re)),
      oneOf: (list) => check(Array.isArray(list) && list.includes(actual), 'to be one of ' + show(list)),
      // Response-level checks name the status / header instead of dumping the whole response object.
      status: (code) => {
        const got = actual && typeof actual === 'object' ? actual.status : undefined;
        if (neg ? got === code : got !== code) throw new Error(got === undefined ? 'expected a response to check the status of (use pw.response.to.have.status(' + show(code) + '))' : 'expected response status ' + show(got) + (neg ? ' not' : '') + ' to be ' + show(code) + (typeof code !== 'number' ? ' (status is a number, e.g. 200)' : ''));
        return chain;
      },
      header: (n) => {
        const has = !!(actual && actual.headers && actual.headers.has(n));
        if (neg ? has : !has) throw new Error('expected response' + (neg ? ' not' : '') + ' to have header ' + show(n));
        return chain;
      },
    };
    chain.an = chain.a; chain.contain = chain.include; chain.eq = chain.equal; chain.deep = { equal: chain.eql }; chain.length = chain.lengthOf;
    Object.defineProperty(chain, 'not', { get() { neg = !neg; return chain; } });
    for (const k of ['to', 'be', 'been', 'is', 'that', 'which', 'and', 'has', 'have', 'with', 'at', 'of', 'same', 'does']) Object.defineProperty(chain, k, { get() { return chain; } });
    Object.defineProperty(chain, 'ok', { get() { return check(!!actual, 'to be truthy'); } });
    Object.defineProperty(chain, 'true', { get() { return check(actual === true, 'to be true'); } });
    Object.defineProperty(chain, 'false', { get() { return check(actual === false, 'to be false'); } });
    Object.defineProperty(chain, 'null', { get() { return check(actual === null, 'to be null'); } });
    Object.defineProperty(chain, 'undefined', { get() { return check(actual === undefined, 'to be undefined'); } });
    Object.defineProperty(chain, 'exist', { get() { return check(actual !== null && actual !== undefined, 'to exist'); } });
    Object.defineProperty(chain, 'empty', { get() { return check(actual !== null && actual !== undefined && (typeof actual === 'object' && !Array.isArray(actual) ? Object.keys(actual).length === 0 : actual.length === 0), 'to be empty'); } });
    return chain;
  }
  const pw = {
    variables: store,
    environment: store,
    collectionVariables: store,
    globals: store,
    info: { phase: input.phase },
    request: { method: input.request.method, url: input.request.url, headers: headerList(input.request.headers), body: input.request.body },
    test(name, fn) {
      try { fn(); out.tests.push({ name: String(name), passed: true }); }
      catch (e) { out.tests.push({ name: String(name), passed: false, error: String(e && e.message !== undefined ? e.message : e) }); }
    },
    expect,
  };
  if (input.response) {
    const r = input.response;
    let parsed; let parsedOk = false;
    pw.response = {
      // status is the numeric code (200); statusText the reason phrase ("OK"); code is kept as an alias of status.
      status: r.status, statusText: r.statusText, code: r.status, responseTime: r.timeMs, headers: headerList(r.headers),
      text: () => r.body,
      json: () => { if (!parsedOk) { parsed = JSON.parse(r.body); parsedOk = true; } return parsed; },
    };
    Object.defineProperty(pw.response, 'to', { get() { return expect(pw.response).to; } });
  }
  const fmt = (a) => a.map((x) => (typeof x === 'string' ? x : show(x))).join(' ').slice(0, ${MAX_LOG_LEN});
  const log = (...a) => { if (out.logs.length < ${MAX_LOG_LINES}) out.logs.push(fmt(a)); };
  const console = { log, info: log, warn: log, error: log, debug: log };
  globalThis.pw = pw; globalThis.console = console;
  globalThis.__pwOut = () => JSON.stringify(out);
  // Freeze intrinsics so a script cannot poison them for the result serialization.
  for (const k of ['Object', 'Array', 'Function', 'String', 'Number', 'Boolean', 'JSON', 'Math', 'RegExp', 'Error', 'Promise', 'Symbol', 'Date', 'Map', 'Set']) {
    const c = globalThis[k]; Object.freeze(c); if (c && c.prototype) Object.freeze(c.prototype);
  }
  Object.freeze(pw);
})();
`;

/** Run one script. Never throws: errors come back in the result. */
export function runScript(code: string, input: ScriptInput, timeoutMs = DEFAULT_SCRIPT_TIMEOUT_MS): ScriptResult {
  const empty: ScriptResult = { ok: false, set: {}, unset: [], tests: [], logs: [] };
  if (code.length > MAX_SCRIPT_LENGTH) return { ...empty, error: `script is longer than ${MAX_SCRIPT_LENGTH} characters` };
  // Dynamic import() is a host hook; refuse it statically (it would also reject asynchronously, outside our try).
  if (/\bimport\s*\(/.test(code) || /\bimport\s*\.\s*meta\b/.test(code)) return { ...empty, error: 'import() is not available in scripts' };
  // Null-prototype sandbox holding only a primitive string.
  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.__pwInput = JSON.stringify(input);
  const ctx = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
  const opts = { timeout: timeoutMs, breakOnSigint: false, filename: `${input.phase}-request-script.js` };
  try {
    vm.runInContext(PRELUDE, ctx, opts);
    vm.runInContext('delete globalThis.__pwInput;', ctx, opts);
  } catch (e) {
    return { ...empty, error: `script setup failed: ${errText(e)}` };
  }
  let error: string | undefined;
  try {
    // Wrapped so top-level return works and user code cannot see our locals.
    vm.runInContext(`(function () { 'use strict';\n${code}\n})();`, ctx, opts);
  } catch (e) {
    error = errText(e);
  }
  let raw: unknown;
  try {
    raw = vm.runInContext('typeof __pwOut === "function" ? __pwOut() : "null"', ctx, { timeout: timeoutMs });
  } catch (e) {
    return { ...empty, error: error ?? `script result unavailable: ${errText(e)}` };
  }
  // Only a primitive string is accepted from the context.
  if (typeof raw !== 'string') return { ...empty, error: error ?? 'script result unavailable' };
  const r = sanitize(raw);
  if (!r) return { ...empty, error: error ?? 'script result unavailable' };
  return { ok: error === undefined, error, ...r };
}

function errText(e: unknown): string {
  // Errors may come from the context realm; read only primitive fields.
  try {
    const msg = e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as { message: string }).message : String(e);
    if (/Script execution timed out/i.test(msg)) return `script timed out (${msg.replace(/.*after\s*/i, '').replace(/\.$/, '') || 'limit'}); stopped`;
    return msg.slice(0, 500);
  } catch {
    return 'script error';
  }
}

function sanitize(raw: string): Omit<ScriptResult, 'ok' | 'error'> | undefined {
  let o: unknown;
  try { o = JSON.parse(raw); } catch { return undefined; }
  if (!o || typeof o !== 'object') return undefined;
  const v = o as Record<string, unknown>;
  const set: Record<string, string> = Object.create(null);
  if (v.set && typeof v.set === 'object') for (const [k, x] of Object.entries(v.set)) if (typeof x === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/.test(k) && !['__proto__', 'constructor', 'prototype'].includes(k)) set[k] = x;
  const unset = Array.isArray(v.unset) ? v.unset.filter((x): x is string => typeof x === 'string') : [];
  const tests = Array.isArray(v.tests)
    ? v.tests.filter((t) => t && typeof t === 'object').map((t: Record<string, unknown>): ScriptTest => ({ name: String(t.name ?? ''), passed: t.passed === true, ...(typeof t.error === 'string' ? { error: t.error } : {}) }))
    : [];
  const logs = Array.isArray(v.logs) ? v.logs.filter((x): x is string => typeof x === 'string') : [];
  return { set: { ...set }, unset, tests, logs };
}
