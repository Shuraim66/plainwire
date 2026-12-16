/**
 * Pre-run requests ("preRun" in a request file): other saved requests that run
 * before this one, each under a condition, so a login/token request can feed
 * captures into the request you send. Optionally the cookie jar is cleared
 * first. No vscode import.
 *
 * Conditions (evaluated right before each pre-run request, in order):
 * - always:     every send.
 * - once:       only the first time in this session (editor) / this run (runner, MCP call).
 * - everyMins:  when it has not run in the last `minutes` minutes (session/run state).
 * - varEquals:  when {{variable}} currently resolves to exactly `value`.
 * - varEmpty:   when {{variable}} is unset or empty (e.g. no token captured yet).
 *
 * Decisions:
 * - Pre-run requests run with the same sender, host gate, cookie jar, token
 *   cache and captured-variable store as the main request, so captures chain.
 * - Their own preRun lists are NOT followed (no recursion, no cycles).
 * - A pre-run request that could not be sent (unresolved variables, network
 *   error, host refused, missing file) stops the main send: nothing else is
 *   sent. A non-2xx status or failed assertion does not stop it; it is reported.
 * - "once" / "everyMins" state is keyed by the pre-run request path and lives
 *   in memory only.
 */
import { FormatError } from '../model/schema';

export const PRE_RUN_CONDITIONS = ['always', 'once', 'everyMins', 'varEquals', 'varEmpty'] as const;
export type PreRunCondition = (typeof PRE_RUN_CONDITIONS)[number];
export const MAX_PRE_RUN = 10;

export interface PreRunStep {
  /** Request file path relative to the requests folder, e.g. "auth/login.json". */
  request: string;
  condition: PreRunCondition;
  /** everyMins */
  minutes?: number;
  /** varEquals / varEmpty */
  variable?: string;
  /** varEquals */
  value?: string;
}

export interface PreRun {
  /** Clear the active cookie jar before the pre-run requests (and the main request). */
  clearCookies?: boolean;
  steps: PreRunStep[];
}

/** Last-run times by request path (memory only). */
export type PreRunState = Map<string, number>;

const VAR_RE = /^[A-Za-z_$][A-Za-z0-9_.$-]{0,99}$/;

/** Parse "preRun". Throws FormatError. Undefined when absent or empty. */
export function parsePreRun(v: unknown): PreRun | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new FormatError('"preRun" must be an object with "steps" and/or "clearCookies"');
  const o = v as Record<string, unknown>;
  const out: PreRun = { steps: [] };
  if (o.clearCookies !== undefined && typeof o.clearCookies !== 'boolean') throw new FormatError('"preRun.clearCookies" must be true or false');
  if (o.clearCookies === true) out.clearCookies = true;
  if (o.steps !== undefined && !Array.isArray(o.steps)) throw new FormatError('"preRun.steps" must be an array');
  const steps = (o.steps ?? []) as unknown[];
  if (steps.length > MAX_PRE_RUN) throw new FormatError(`"preRun.steps" has more than ${MAX_PRE_RUN} entries`);
  steps.forEach((s, i) => {
    const at = `"preRun.steps[${i}]"`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new FormatError(`${at} must be an object`);
    const x = s as Record<string, unknown>;
    if (typeof x.request !== 'string' || !x.request.trim()) throw new FormatError(`${at}.request must be a request file path`);
    const request = x.request.trim().replace(/\\/g, '/');
    if (request.startsWith('/') || /^[A-Za-z]:/.test(request) || request.split('/').includes('..') || request.includes('\0')) throw new FormatError(`${at}.request must be a path inside the requests folder`);
    const condition = (x.condition ?? 'always') as PreRunCondition;
    if (!PRE_RUN_CONDITIONS.includes(condition)) throw new FormatError(`${at}.condition must be one of ${PRE_RUN_CONDITIONS.join(', ')}`);
    const step: PreRunStep = { request, condition };
    if (condition === 'everyMins') {
      if (typeof x.minutes !== 'number' || !Number.isFinite(x.minutes) || x.minutes <= 0 || x.minutes > 7 * 24 * 60) throw new FormatError(`${at}.minutes must be a number of minutes (more than 0, at most 10080)`);
      step.minutes = x.minutes;
    }
    if (condition === 'varEquals' || condition === 'varEmpty') {
      if (typeof x.variable !== 'string' || !VAR_RE.test(x.variable.trim())) throw new FormatError(`${at}.variable must be a variable name`);
      step.variable = x.variable.trim();
    }
    if (condition === 'varEquals') {
      if (x.value !== undefined && typeof x.value !== 'string') throw new FormatError(`${at}.value must be a string`);
      step.value = (x.value as string | undefined) ?? '';
    }
    out.steps.push(step);
  });
  return out.steps.length || out.clearCookies ? out : undefined;
}

export function serializePreRun(p: PreRun | undefined): Record<string, unknown> | undefined {
  if (!p || (!p.steps.length && !p.clearCookies)) return undefined;
  const out: Record<string, unknown> = {};
  if (p.clearCookies) out.clearCookies = true;
  if (p.steps.length) {
    out.steps = p.steps.map((s) => {
      const o: Record<string, unknown> = { request: s.request, condition: s.condition };
      if (s.condition === 'everyMins') o.minutes = s.minutes;
      if (s.condition === 'varEquals' || s.condition === 'varEmpty') o.variable = s.variable;
      if (s.condition === 'varEquals') o.value = s.value ?? '';
      return o;
    });
  }
  return out;
}

/** Should this step run now? `vars` is the merged variable view (first map wins). */
export function shouldRun(step: PreRunStep, state: PreRunState, vars: Record<string, string>, now: number): { run: boolean; reason: string } {
  const last = state.get(step.request);
  switch (step.condition) {
    case 'always': return { run: true, reason: 'always' };
    case 'once': return last === undefined ? { run: true, reason: 'first run' } : { run: false, reason: 'already ran once' };
    case 'everyMins': {
      const ms = (step.minutes ?? 0) * 60_000;
      if (last === undefined) return { run: true, reason: 'first run' };
      return now - last >= ms ? { run: true, reason: `more than ${step.minutes} min since last run` } : { run: false, reason: `ran less than ${step.minutes} min ago` };
    }
    case 'varEquals': {
      const v = Object.hasOwn(vars, step.variable ?? '') ? vars[step.variable!] : undefined;
      return v === (step.value ?? '') ? { run: true, reason: `{{${step.variable}}} is the value` } : { run: false, reason: `{{${step.variable}}} is not the value` };
    }
    case 'varEmpty': {
      const v = Object.hasOwn(vars, step.variable ?? '') ? vars[step.variable!] : undefined;
      return v === undefined || v === '' ? { run: true, reason: `{{${step.variable}}} is empty` } : { run: false, reason: `{{${step.variable}}} is set` };
    }
  }
}

export function describeStep(s: PreRunStep): string {
  switch (s.condition) {
    case 'always': return 'always';
    case 'once': return 'only once';
    case 'everyMins': return `every ${s.minutes} min`;
    case 'varEquals': return `when {{${s.variable}}} is "${s.value ?? ''}"`;
    case 'varEmpty': return `when {{${s.variable}}} is empty`;
  }
}
