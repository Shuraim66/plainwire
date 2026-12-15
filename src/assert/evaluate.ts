/**
 * Declarative response assertions (docs/SCHEMA_PRELAUNCH.md section 2). Pure.
 * Golden-tested against test/fixtures/parity/assertions.json (shared with the Go CLI).
 */
import { Assertion, parseJsonPath, RequestExpect } from '../model/schema';
import { substitute, VarMap } from '../model/variables';

export interface AssertResponse {
  status: number;
  headers: [string, string][];
  bodyText: string;
  timeMs: number;
  error?: string;
}

export interface AssertionCheck {
  label: string;
  passed: boolean;
  expected: string;
  received: string;
}

export interface ExpectResult {
  /** Status check AND every assertion AND time. */
  passed: boolean;
  statusPassed: boolean;
  checks: AssertionCheck[];
}

const MASK = '<masked>';
const SENSITIVE = /authorization|cookie|token|secret|password|passwd|api[-_]?key|session/i;
const MAX_RECEIVED = 120;

const compact = (v: unknown): string => JSON.stringify(v) ?? 'undefined';
const trunc = (s: string): string => (s.length > MAX_RECEIVED ? s.slice(0, MAX_RECEIVED) + '...' : s);

function jsonType(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

/** Deep JSON equality; numbers compare numerically (41.0 == 41 after parse). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => deepEqual(x, bb[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  if (ak.length !== Object.keys(bo).length) return false;
  return ak.every((k) => Object.prototype.hasOwnProperty.call(bo, k) && deepEqual(ao[k], bo[k]));
}

/** Status check with the runner's rules: expect.status, else any 2xx; transport error fails. */
export function statusPasses(expect: RequestExpect | undefined, res: { status: number; error?: string }): boolean {
  if (res.error) return false;
  if (expect?.status !== undefined) return res.status === expect.status;
  return res.status >= 200 && res.status < 300;
}

function label(a: Assertion): string {
  if (a.source === 'json') return `json ${a.path} ${a.op}`;
  if (a.source === 'header') return `header ${(a.name ?? '').toLowerCase()} ${a.op}`;
  return `body ${a.op}`;
}

function expectedText(a: Assertion, value: unknown): string {
  switch (a.op) {
    case 'exists':
      return 'exists';
    case 'notExists':
      return 'absent';
    case 'type':
      return String(value);
    default:
      return compact(value);
  }
}

function isMasked(a: Assertion): boolean {
  if (a.source === 'header') return SENSITIVE.test(a.name ?? '');
  if (a.source === 'json') {
    const segs = parseJsonPath(a.path ?? '');
    const last = segs?.length ? segs[segs.length - 1] : undefined;
    return typeof last === 'string' && SENSITIVE.test(last);
  }
  return false;
}

export type Lookup = { found: true; value: unknown } | { found: false };

export function walk(root: unknown, segs: (string | number)[]): Lookup {
  let cur: unknown = root;
  for (const s of segs) {
    if (typeof s === 'number') {
      if (!Array.isArray(cur) || s >= cur.length) return { found: false };
      cur = cur[s];
    } else {
      if (typeof cur !== 'object' || cur === null || Array.isArray(cur) || !Object.prototype.hasOwnProperty.call(cur, s)) return { found: false };
      cur = (cur as Record<string, unknown>)[s];
    }
  }
  return { found: true, value: cur };
}

function evalOne(a: Assertion, value: unknown, res: AssertResponse, json: () => { ok: boolean; value?: unknown }): { passed: boolean; received: string } {
  const presence = (found: boolean) => {
    if (a.op === 'exists') return { passed: found, received: found ? 'present' : 'missing' };
    return { passed: !found, received: found ? 'present' : 'missing' };
  };
  if (a.source === 'body') {
    const received = `body (${Buffer.byteLength(res.bodyText, 'utf8')} bytes)`;
    const has = res.bodyText.includes(String(value));
    return { passed: a.op === 'contains' ? has : !has, received };
  }
  if (a.source === 'header') {
    const want = (a.name ?? '').toLowerCase();
    const vals = res.headers.filter(([k]) => k.toLowerCase() === want).map(([, v]) => v);
    if (a.op === 'exists' || a.op === 'notExists') return presence(vals.length > 0);
    if (!vals.length) return { passed: false, received: 'missing' };
    const joined = vals.join(', ');
    const passed = a.op === 'equals' ? joined === value : joined.includes(String(value));
    return { passed, received: trunc(compact(joined)) };
  }
  const parsed = json();
  if (!parsed.ok) return { passed: false, received: 'invalid JSON body' };
  const hit = walk(parsed.value, parseJsonPath(a.path ?? '') ?? []);
  if (a.op === 'exists' || a.op === 'notExists') return presence(hit.found);
  if (!hit.found) return { passed: false, received: 'missing' };
  const actual = hit.value;
  if (a.op === 'type') {
    const t = jsonType(actual);
    return { passed: t === value, received: t };
  }
  const received = trunc(compact(actual));
  switch (a.op) {
    case 'equals':
      return { passed: deepEqual(actual, value), received };
    case 'notEquals':
      return { passed: !deepEqual(actual, value), received };
    case 'contains':
      if (typeof actual === 'string') return { passed: typeof value === 'string' && actual.includes(value), received };
      if (Array.isArray(actual)) return { passed: actual.some((x) => deepEqual(x, value)), received };
      return { passed: false, received };
    default:
      return { passed: false, received };
  }
}

/**
 * Evaluate expect.assertions and expect.maxTimeMs. `redact` runs over every
 * expected/received string (registered secrets never leave this function).
 */
export function evaluateExpect(
  expect: RequestExpect | undefined,
  res: AssertResponse,
  maps: VarMap[],
  redact: (s: string) => string = (s) => s,
): ExpectResult {
  const checks: AssertionCheck[] = [];
  let parsedCache: { ok: boolean; value?: unknown } | undefined;
  const json = () => {
    if (!parsedCache) {
      try {
        parsedCache = { ok: true, value: JSON.parse(res.bodyText) };
      } catch {
        parsedCache = { ok: false };
      }
    }
    return parsedCache;
  };
  for (const a of expect?.assertions ?? []) {
    let value = a.value;
    let unresolved = false;
    if (typeof value === 'string') {
      const r = substitute(value, ...maps);
      if (r.missing.length) unresolved = true;
      else value = r.text;
    }
    let expected = expectedText(a, value);
    let out: { passed: boolean; received: string };
    if (res.error) out = { passed: false, received: 'no response' };
    else if (unresolved) out = { passed: false, received: 'unresolved variable' };
    else out = evalOne(a, value, res, json);
    let received = out.received;
    if (isMasked(a)) {
      expected = MASK;
      received = MASK;
    }
    checks.push({ label: label(a), passed: out.passed, expected: redact(expected), received: redact(received) });
  }
  if (expect?.maxTimeMs !== undefined) {
    const passed = !res.error && res.timeMs <= expect.maxTimeMs;
    checks.push({ label: 'time maxTimeMs', passed, expected: `<= ${expect.maxTimeMs} ms`, received: res.error ? 'no response' : `${Math.round(res.timeMs)} ms` });
  }
  const statusPassed = statusPasses(expect, res);
  return { passed: statusPassed && checks.every((c) => c.passed), statusPassed, checks };
}

/** "label: expected e, received r" for each failing check, joined by "; ". */
export function failingChecksMessage(checks: AssertionCheck[]): string {
  return checks.filter((c) => !c.passed).map((c) => `${c.label}: expected ${c.expected}, received ${c.received}`).join('; ');
}
