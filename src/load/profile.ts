/**
 * Load profiles (pure): Fixed, Ramp up, Spike, Peak as VU stages, plus the
 * validation of a full load configuration and the p95 threshold gate.
 * Shared with the Go CLI (cli/internal/load/profile.go) through the golden
 * cases in test/fixtures/parity/load.json. Change both sides together.
 *
 * A profile is a start VU count and linear stages (k6 style): during a stage
 * the target VU count moves linearly from the previous target to the stage's
 * target. VUs above the current target finish their iteration and wait.
 */
import { LOAD_CAPS } from './caps';

export type ProfileKind = 'fixed' | 'ramp' | 'spike' | 'peak';
export const PROFILE_KINDS: ProfileKind[] = ['fixed', 'ramp', 'spike', 'peak'];

export interface LoadProfile {
  kind: ProfileKind;
  /** Target VUs (fixed, ramp) or peak VUs (spike, peak). */
  vus: number;
  /** fixed / spike / peak: total seconds. ramp: hold seconds at `vus`. */
  durationSeconds: number;
  /** ramp only. */
  rampUpSeconds?: number;
  rampDownSeconds?: number;
  /** spike / peak: baseline VUs (default: vus / 10, at least 1). */
  baseVus?: number;
  /** fixed only: total iterations (collection loops across all VUs) instead of a duration; the duration is then the time limit. */
  iterations?: number;
  /** Pause after each iteration, per VU. */
  thinkTimeMs?: number;
  /** Total request-rate cap across all VUs; 0 = none. */
  rps: number;
  /** Fail the run when p95 latency is above this (ms). */
  p95ThresholdMs?: number;
}

export interface Stage { durationSeconds: number; targetVus: number }
export interface Schedule { startVus: number; stages: Stage[]; totalSeconds: number; maxVus: number }

export const MAX_THINK_MS = 60_000;
export const MAX_THRESHOLD_MS = 600_000;

export function defaultBaseVus(vus: number): number {
  return Math.max(1, Math.round(vus / 10));
}

/** The VU stages of a profile. */
export function schedule(p: LoadProfile): Schedule {
  const v = p.vus;
  const T = p.durationSeconds;
  const base = Math.min(p.baseVus ?? defaultBaseVus(v), v);
  let startVus = v;
  let stages: Stage[];
  switch (p.kind) {
    case 'ramp':
      startVus = 0;
      stages = [
        { durationSeconds: p.rampUpSeconds ?? 0, targetVus: v },
        { durationSeconds: T, targetVus: v },
        { durationSeconds: p.rampDownSeconds ?? 0, targetVus: 0 },
      ];
      break;
    case 'spike':
      // Baseline, a sudden jump to the peak, a short hold, a sudden drop, then recovery at the baseline.
      startVus = base;
      stages = [
        { durationSeconds: T * 0.2, targetVus: base },
        { durationSeconds: T * 0.05, targetVus: v },
        { durationSeconds: T * 0.2, targetVus: v },
        { durationSeconds: T * 0.05, targetVus: base },
        { durationSeconds: T * 0.5, targetVus: base },
      ];
      break;
    case 'peak':
      // Gradual climb to the peak, a sustained hold, gradual return to the baseline.
      startVus = base;
      stages = [
        { durationSeconds: T * 0.3, targetVus: v },
        { durationSeconds: T * 0.4, targetVus: v },
        { durationSeconds: T * 0.3, targetVus: base },
      ];
      break;
    default:
      stages = [{ durationSeconds: T, targetVus: v }];
  }
  stages = stages.filter((s) => s.durationSeconds > 0);
  const totalSeconds = stages.reduce((a, s) => a + s.durationSeconds, 0);
  const maxVus = Math.max(startVus, ...stages.map((s) => s.targetVus));
  return { startVus, stages, totalSeconds, maxVus };
}

/** Target VUs at t seconds since start (rounded to the nearest whole VU). */
export function vusAt(s: Schedule, t: number): number {
  let from = s.startVus;
  let at = 0;
  for (const st of s.stages) {
    if (t < at + st.durationSeconds) return Math.round(from + (st.targetVus - from) * ((t - at) / st.durationSeconds));
    at += st.durationSeconds;
    from = st.targetVus;
  }
  return from;
}

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

/**
 * Validate a full load configuration. Same rules and messages as
 * load.Profile.Validate in the CLI (flag names in the messages are the CLI's).
 */
export function validateProfile(p: LoadProfile): string | undefined {
  if (!PROFILE_KINDS.includes(p.kind)) return '--profile must be fixed, ramp, spike or peak';
  if (!isInt(p.vus) || p.vus < 1 || p.vus > LOAD_CAPS.maxVus) return `--vus must be 1 to ${LOAD_CAPS.maxVus}`;
  if (p.kind === 'ramp') {
    const parts = [p.rampUpSeconds ?? 0, p.durationSeconds, p.rampDownSeconds ?? 0];
    const total = parts.reduce((a, b) => a + b, 0);
    if (parts.some((x) => !(x >= 0)) || !(total >= LOAD_CAPS.minDurationSeconds && total <= LOAD_CAPS.maxDurationSeconds)) {
      return '--ramp-up, --duration (hold) and --ramp-down must each be 0 or more and total 1s to 10m0s';
    }
  } else if (!(p.durationSeconds >= LOAD_CAPS.minDurationSeconds && p.durationSeconds <= LOAD_CAPS.maxDurationSeconds)) {
    return '--duration must be 1s to 10m0s';
  }
  if (p.kind !== 'ramp' && (p.rampUpSeconds || p.rampDownSeconds)) return '--ramp-up and --ramp-down only work with the ramp profile';
  if (p.baseVus !== undefined) {
    if (p.kind !== 'spike' && p.kind !== 'peak') return '--base-vus only works with the spike and peak profiles';
    if (!isInt(p.baseVus) || p.baseVus < 0 || p.baseVus > p.vus) return '--base-vus must be 0 to --vus';
  }
  if (p.iterations !== undefined) {
    if (p.kind !== 'fixed') return '--iterations only works with the fixed profile';
    if (!isInt(p.iterations) || p.iterations < 1 || p.iterations > LOAD_CAPS.maxRequests) return `--iterations must be 1 to ${LOAD_CAPS.maxRequests}`;
  }
  if (p.thinkTimeMs !== undefined && (!isInt(p.thinkTimeMs) || p.thinkTimeMs < 0 || p.thinkTimeMs > MAX_THINK_MS)) return '--think-time must be 0 to 1m0s';
  if (!isInt(p.rps) || p.rps < 0 || p.rps > LOAD_CAPS.maxRps) return `--rps must be 0 (no limit) to ${LOAD_CAPS.maxRps}`;
  if (p.p95ThresholdMs !== undefined && !(p.p95ThresholdMs > 0 && p.p95ThresholdMs <= MAX_THRESHOLD_MS)) return `--threshold-p95 must be more than 0 and at most ${MAX_THRESHOLD_MS} ms`;
  return undefined;
}

/** Warning shown (and confirmed in the panel) above the high-load VU count. */
export function highLoadWarning(vus: number): string | undefined {
  return vus > LOAD_CAPS.warnVus
    ? `High load: ${vus} virtual users (more than ${LOAD_CAPS.warnVus}). Only run this against hosts you own or are allowed to test; it can overload a small server.`
    : undefined;
}

export interface ThresholdResult { p95ThresholdMs: number; p95Ms: number; pass: boolean }

/** p95 gate: passes when there were requests and p95 <= threshold. */
export function evaluateThreshold(p95Ms: number, requests: number, thresholdMs: number | undefined): ThresholdResult | undefined {
  if (thresholdMs === undefined) return undefined;
  return { p95ThresholdMs: thresholdMs, p95Ms, pass: requests > 0 && p95Ms <= thresholdMs };
}
