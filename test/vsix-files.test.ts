/** Every media/ file a webview loads must be packaged (.vscodeignore is an allow-list). */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.join(__dirname, '..');
const allow = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8').split(/\r?\n/).filter((l) => l.startsWith('!')).map((l) => l.slice(1));

describe('.vscodeignore', () => {
  it('includes every media file referenced from src/ui', () => {
    const refs = new Set<string>();
    for (const f of fs.readdirSync(path.join(root, 'src', 'ui'))) {
      const text = fs.readFileSync(path.join(root, 'src', 'ui', f), 'utf8');
      for (const m of text.matchAll(/'media',\s*'([^']+)'/g)) refs.add(`media/${m[1]}`);
      for (const m of text.matchAll(/u\('([a-z.]+\.(?:js|css))'\)/g)) refs.add(`media/${m[1]}`);
      for (const m of text.matchAll(/css\('([a-z.]+\.css)'\)/g)) refs.add(`media/${m[1]}`);
    }
    expect(refs.size).toBeGreaterThan(5);
    for (const r of refs) if (!r.includes('methods')) expect(allow, r).toContain(r);
  });
});
