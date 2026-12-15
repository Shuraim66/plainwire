// Load profiles, validation and the p95 gate: parity with the Go CLI (load.json).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateThreshold, highLoadWarning, LoadProfile, schedule, validateProfile, vusAt } from '../src/load/profile';

interface Golden {
  schedules: { profile: LoadProfile; startVus: number; stages: [number, number][]; totalSeconds: number; maxVus: number; at: [number, number][] }[];
  validateProfile: { profile: LoadProfile; error: string | null }[];
  threshold: { p95Ms: number; requests: number; thresholdMs: number; pass: boolean }[];
}
const g = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'parity', 'load.json'), 'utf8')) as Golden;

describe('load profiles (parity: load.json)', () => {
  it.each(g.schedules.map((c) => [c.profile.kind + ' ' + JSON.stringify(c.profile), c] as const))('schedule %s', (_, c) => {
    const s = schedule(c.profile);
    expect(s.startVus).toBe(c.startVus);
    expect(s.maxVus).toBe(c.maxVus);
    expect(s.totalSeconds).toBeCloseTo(c.totalSeconds, 9);
    expect(s.stages.length).toBe(c.stages.length);
    s.stages.forEach((st, i) => { expect(st.durationSeconds).toBeCloseTo(c.stages[i][0], 9); expect(st.targetVus).toBe(c.stages[i][1]); });
    for (const [t, want] of c.at) expect(vusAt(s, t), `t=${t}`).toBe(want);
  });
  it.each(g.validateProfile)('validate %j', (c) => expect(validateProfile(c.profile) ?? null).toBe(c.error));
  it.each(g.threshold)('threshold %j', (c) => expect(evaluateThreshold(c.p95Ms, c.requests, c.thresholdMs)!.pass).toBe(c.pass));
  it('no threshold set: no verdict', () => expect(evaluateThreshold(5, 10, undefined)).toBeUndefined());
  it('high-load warning only above 100 VUs', () => {
    expect(highLoadWarning(100)).toBeUndefined();
    expect(highLoadWarning(101)).toMatch(/High load: 101 virtual users/);
  });
  it('ramp ramps monotonically up, holds, then down to 0', () => {
    const s = schedule({ kind: 'ramp', vus: 50, durationSeconds: 10, rampUpSeconds: 10, rampDownSeconds: 10, rps: 0 });
    const up = Array.from({ length: 11 }, (_, i) => vusAt(s, i));
    expect(up).toEqual([...up].sort((a, b) => a - b));
    expect(vusAt(s, 15)).toBe(50);
    expect(vusAt(s, 29.99)).toBe(0);
  });
});

