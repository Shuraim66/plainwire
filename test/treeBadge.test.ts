import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

vi.mock('vscode', () => ({}));
import { methodIconFiles } from '../src/ui/tree';

describe('methodIconFiles', () => {
  it('maps known methods to their svg pair', () => {
    for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'WS', 'SSE']) {
      expect(methodIconFiles(m)).toEqual({ dark: `${m}.svg`, light: `${m}-light.svg` });
    }
  });
  it('is case-insensitive and falls back to OTHER', () => {
    expect(methodIconFiles('get').dark).toBe('GET.svg');
    expect(methodIconFiles('HEAD')).toEqual({ dark: 'OTHER.svg', light: 'OTHER-light.svg' });
    expect(methodIconFiles('')).toEqual({ dark: 'OTHER.svg', light: 'OTHER-light.svg' });
  });
  it('every mapped icon file exists', () => {
    for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'WS', 'SSE', 'X']) {
      const f = methodIconFiles(m);
      for (const n of [f.dark, f.light]) expect(fs.existsSync(path.join(__dirname, '..', 'media', 'methods', n))).toBe(true);
    }
  });
});
