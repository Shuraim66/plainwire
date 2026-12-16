/**
 * Data-driven and repeated collection runs. Each iteration runs the whole
 * collection in order (captures chain within an iteration, never across), with
 * the iteration's data row layered over the base variables. Iterations may
 * run in parallel (bounded); results are reported in iteration order,
 * whatever finishes first. Contract shared with cli/internal/runner
 * RunIterations (docs/DATA_RUNS.md).
 */
import type { VarMap } from '../model/variables';
import { looksSecret } from '../model/variables';
import type { Sender } from '../http/send';
import { Redactor } from '../security/redact';
import { TokenCache } from '../auth/oauth2';
import { CookieJar } from '../http/cookies';
import { runCollection, RunItem, RunResult, RunSummary } from './runner';

export const MAX_PARALLEL = 16;
export const MAX_ITERATIONS = 10000;

export interface IterationResult extends RunResult {
  /** 1-based iteration number. */
  iteration: number;
}

export interface IterationSummary extends Omit<RunSummary, 'results'> {
  results: IterationResult[];
  iterations: number;
  parallel: number;
  /** Data file base name, when one was used. */
  dataFile?: string;
}

type RunOpts = NonNullable<Parameters<typeof runCollection>[3]>;

export interface IterationOptions extends Omit<RunOpts, 'captured' | 'onResult'> {
  /** Data rows (one per iteration). Iterations beyond the rows reuse them cyclically, like Postman. */
  rows?: VarMap[];
  /** Number of iterations. Default: rows.length, or 1. */
  iterations?: number;
  /** Concurrent iterations, 1..16. Default 1. With more than 1, each iteration gets its own in-memory cookie jar. */
  parallel?: number;
  dataFile?: string;
  onResult?: (r: IterationResult) => void;
  /**
   * Where the data row goes in the variable precedence. Default 0 (above all
   * base maps). The extension uses 0: data overrides environment and .env.
   */
  dataIndex?: number;
  /** With exactly one iteration, captures go here (the editor's session store) instead of a fresh map. */
  sharedCaptured?: VarMap;
}

/** Validate iteration/parallel counts. Throws with a user-facing message. */
export function iterationPlan(rows: VarMap[] | undefined, iterations?: number, parallel?: number): { iterations: number; parallel: number } {
  const n = iterations ?? (rows?.length || 1);
  if (!Number.isInteger(n) || n < 1 || n > MAX_ITERATIONS) throw new Error(`Iterations must be 1 to ${MAX_ITERATIONS}.`);
  if (rows && rows.length === 0) throw new Error('The data file has no rows.');
  const p = parallel ?? 1;
  if (!Number.isInteger(p) || p < 1 || p > MAX_PARALLEL) throw new Error(`Parallel must be 1 to ${MAX_PARALLEL}.`);
  return { iterations: n, parallel: Math.min(p, n) };
}

export async function runIterations(items: RunItem[], baseMaps: VarMap[], send: Sender, opts: IterationOptions = {}): Promise<IterationSummary> {
  const { iterations, parallel } = iterationPlan(opts.rows, opts.iterations, opts.parallel);
  const redactor = opts.redactor ?? new Redactor();
  const tokenCache = opts.tokenCache ?? new TokenCache();
  // Secret-looking data columns are masked like secret-looking --var values.
  for (const row of opts.rows ?? []) for (const [k, v] of Object.entries(row)) if (looksSecret(k) && v) redactor.add(v);
  const started = Date.now();
  // "once" / "everyMins" pre-run state spans the whole run (all iterations).
  const preRun = opts.preRun ? { ...opts.preRun, state: opts.preRun.state ?? new Map() } : undefined;
  const perIter: IterationResult[][] = new Array(iterations);
  let cancelled = false;
  // Results are emitted in iteration order: buffer later iterations until earlier ones finish.
  let nextEmit = 0;
  const done = new Array<boolean>(iterations).fill(false);
  const flush = () => {
    while (nextEmit < iterations && done[nextEmit]) {
      for (const r of perIter[nextEmit]) opts.onResult?.(r);
      nextEmit++;
    }
  };
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= iterations) return;
      if (opts.isCancelled?.()) { cancelled = true; perIter[i] = []; done[i] = true; if (parallel > 1) flush(); continue; }
      const row = opts.rows ? opts.rows[i % opts.rows.length] : undefined;
      const maps = baseMaps.slice();
      if (row) maps.splice(Math.min(opts.dataIndex ?? 0, maps.length), 0, row);
      // {{$iteration}}: the data-row number (1-based) with a data file, else the iteration number.
      // Lowest precedence: a variable or data column named $iteration wins.
      maps.push({ $iteration: String(opts.rows?.length ? (i % opts.rows.length) + 1 : i + 1) });
      const captured: VarMap = iterations === 1 && opts.sharedCaptured ? opts.sharedCaptured : {};
      const s = await runCollection(items, [captured, ...maps], send, {
        ...opts,
        preRun,
        redactor,
        tokenCache,
        captured,
        cookieJar: parallel > 1 ? new CookieJar() : opts.cookieJar,
        onCookiesChanged: parallel > 1 ? undefined : opts.onCookiesChanged,
        // Sequential: stream rows as they finish (already in order). Parallel: buffered by flush().
        onResult: parallel === 1 && opts.onResult ? (r) => opts.onResult!({ ...r, iteration: i + 1 }) : undefined,
      });
      if (s.cancelled) cancelled = true;
      perIter[i] = s.results.map((r) => ({ ...r, iteration: i + 1 }));
      done[i] = true;
      if (parallel > 1) flush();
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  const results = perIter.flat();
  const passed = results.filter((r) => r.passed).length;
  const skipped = results.filter((r) => r.skipped).length;
  const out: IterationSummary = { results, passed, failed: results.length - passed - skipped, skipped, totalMs: Date.now() - started, cancelled, iterations, parallel };
  if (opts.dataFile) out.dataFile = opts.dataFile;
  return out;
}
