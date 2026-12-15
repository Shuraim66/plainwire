import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => ({}));
import { toProfile, uiMessage } from '../src/ui/loadPanel';
import { validateProfile } from '../src/load/profile';

describe('load panel: webview profile coercion and messages', () => {
  it('untrusted profile objects are coerced; bad types fail validation', () => {
    expect(toProfile({ kind: 'ramp', vus: 3, durationSeconds: 5, rampUpSeconds: 2, rps: 0 })).toEqual({ kind: 'ramp', vus: 3, durationSeconds: 5, rampUpSeconds: 2, rps: 0 });
    expect(validateProfile(toProfile({ kind: 'evil', vus: 3, durationSeconds: 5 })!)).toMatch(/--profile/);
    expect(validateProfile(toProfile({ kind: 'fixed', vus: '3', durationSeconds: 5 })!)).toMatch(/--vus/);
    expect(toProfile(null)).toBeUndefined();
  });
  it('messages use panel wording', () => {
    expect(uiMessage('--vus must be 1 to 1000')).toBe('VUs must be 1 to 1000');
    expect(uiMessage('--base-vus must be 0 to --vus')).toBe('Base VUs must be 0 to VUs');
  });
});
