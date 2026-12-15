/**
 * Load test caps and pure helpers, shared with the Go CLI by golden cases
 * (test/fixtures/parity/load.json, checked by test/load.test.ts and
 * cli/internal/load/parity_test.go). Change both sides together.
 */
export const LOAD_CAPS = {
  maxVus: 1000,
  /** Above this many VUs the panel shows a warning and asks for an explicit confirmation. */
  warnVus: 100,
  minDurationSeconds: 1,
  maxDurationSeconds: 600,
  maxRps: 1000,
  maxRequests: 1_000_000,
} as const;

export interface LoadConfig {
  vus: number;
  durationSeconds: number;
  /** Total request-rate cap across all VUs; 0 = none. */
  rps: number;
}

/** Same rules and messages as load.Config.Validate in the CLI (flag names in the messages are the CLI's). */
export function validateLoadConfig(c: LoadConfig): string | undefined {
  if (!Number.isInteger(c.vus) || c.vus < 1 || c.vus > LOAD_CAPS.maxVus) return `--vus must be 1 to ${LOAD_CAPS.maxVus}`;
  if (!(c.durationSeconds >= LOAD_CAPS.minDurationSeconds && c.durationSeconds <= LOAD_CAPS.maxDurationSeconds)) return '--duration must be 1s to 10m0s';
  if (!Number.isInteger(c.rps) || c.rps < 0 || c.rps > LOAD_CAPS.maxRps) return `--rps must be 0 (no limit) to ${LOAD_CAPS.maxRps}`;
  return undefined;
}

/** Loopback host (always allowed to receive load): localhost, *.localhost, 127.0.0.0/8, ::1. Mirrors runner.IsLocal. */
export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (/^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(h)) return h.split('.').every((p) => Number(p) <= 255);
  if (h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  const mapped = /^::ffff:(127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  return !!mapped && isLoopbackHost(mapped[1]);
}

/** Nearest-rank percentile of sorted samples (load.Percentile). */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  let i = Math.ceil((p / 100) * sorted.length) - 1;
  if (i < 0) i = 0;
  if (i >= sorted.length) i = sorted.length - 1;
  return sorted[i];
}

export interface Latency { min: number; mean: number; p50: number; p90: number; p95: number; p99: number; max: number }

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** load.summarize: exact nearest-rank percentiles, ms rounded to 2 decimals. */
export function summarizeLatency(samples: number[]): Latency {
  const s = [...samples].sort((a, b) => a - b);
  if (!s.length) return { min: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0, max: 0 };
  const sum = s.reduce((a, b) => a + b, 0);
  return { min: round(s[0], 2), mean: round(sum / s.length, 2), p50: round(percentile(s, 50), 2), p90: round(percentile(s, 90), 2), p95: round(percentile(s, 95), 2), p99: round(percentile(s, 99), 2), max: round(s[s.length - 1], 2) };
}
