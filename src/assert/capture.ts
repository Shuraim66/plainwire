/**
 * Variable capture (docs/CAPTURE.md). Pure: reads a received response and
 * returns the values to store plus one check per capture for reports.
 * Golden-tested against test/fixtures/parity/captures.json (shared with the Go CLI).
 */
import { Capture, parseJsonPath } from '../model/schema';
import { VarMap } from '../model/variables';
import { AssertionCheck, AssertResponse, walk } from './evaluate';

export const CAPTURE_SENSITIVE = /authorization|cookie|token|secret|password|passwd|api[-_]?key|session|credential|bearer|jwt/i;
const MASK = '<masked>';
const MAX_SHOWN = 120;

export interface CaptureResult {
  /** Values to store (raw; the caller registers `secrets` with its redactor first). */
  vars: VarMap;
  /** Captured values that must be masked everywhere. */
  secrets: string[];
  /** One check per capture; strings already masked for secret captures. */
  checks: AssertionCheck[];
  passed: boolean;
}

/** A capture is secret when marked, or its variable, JSON key or header name looks secret. */
export function captureIsSecret(c: Capture): boolean {
  if (c.secret || CAPTURE_SENSITIVE.test(c.var)) return true;
  if (c.source === 'header') return CAPTURE_SENSITIVE.test(c.name ?? '');
  if (c.source === 'json') {
    const segs = parseJsonPath(c.path ?? '');
    const last = segs?.length ? segs[segs.length - 1] : undefined;
    return typeof last === 'string' && CAPTURE_SENSITIVE.test(last);
  }
  return false;
}

export function captureLabel(c: Capture): string {
  const from = c.source === 'json' ? `json ${c.path}` : c.source === 'header' ? `header ${(c.name ?? '').toLowerCase()}` : 'status';
  return `capture {{${c.var}}} from ${from}`;
}

/** Strings as-is; everything else as compact JSON. */
export function captureText(v: unknown): string {
  return typeof v === 'string' ? v : (JSON.stringify(v) ?? 'null');
}

export function evaluateCaptures(captures: Capture[] | undefined, res: AssertResponse): CaptureResult {
  const out: CaptureResult = { vars: {}, secrets: [], checks: [], passed: true };
  if (!captures?.length) return out;
  let parsed: { ok: boolean; value?: unknown } | undefined;
  const json = () => {
    if (!parsed) {
      try {
        parsed = { ok: true, value: JSON.parse(res.bodyText) };
      } catch {
        parsed = { ok: false };
      }
    }
    return parsed;
  };
  for (const c of captures) {
    const secret = captureIsSecret(c);
    let value: string | undefined;
    let miss = '';
    if (res.error) miss = 'no response';
    else if (c.source === 'status') value = String(res.status);
    else if (c.source === 'header') {
      const want = (c.name ?? '').trim().toLowerCase();
      const h = res.headers.find(([k]) => k.toLowerCase() === want);
      if (h) value = h[1];
      else miss = 'header missing';
    } else {
      const j = json();
      const segs = parseJsonPath(c.path ?? '');
      if (!j.ok) miss = 'body is not JSON';
      else if (!segs) miss = 'invalid path';
      else {
        const r = walk(j.value, segs);
        if (r.found) value = captureText(r.value);
        else miss = 'missing';
      }
    }
    const check: AssertionCheck = { label: captureLabel(c), passed: value !== undefined, expected: 'a value', received: miss };
    if (value !== undefined) {
      out.vars[c.var] = value;
      if (secret && value !== '') out.secrets.push(value);
      check.received = secret ? MASK : value.length > MAX_SHOWN ? value.slice(0, MAX_SHOWN) + '...' : value;
    } else out.passed = false;
    out.checks.push(check);
  }
  return out;
}
