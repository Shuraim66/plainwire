import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { editorCsp } from '../src/ui/csp';

const root = path.join(__dirname, '..');

describe('request editor webview (Monaco body editor)', () => {
  const csp = editorCsp('vscode-resource:', 'N0NCE');
  const directive = (name: string) => csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(name + ' ')) ?? '';

  it('scripts need the nonce; no inline or eval', () => {
    expect(directive('script-src')).toBe("script-src 'nonce-N0NCE'");
    expect(csp).not.toContain('unsafe-eval');
  });

  it('style elements need the nonce or an extension file; only style attributes are inline', () => {
    expect(directive('style-src')).toBe("style-src vscode-resource: 'nonce-N0NCE'");
    expect(directive('style-src-attr')).toBe("style-src-attr 'unsafe-inline'");
  });

  it('allows the blob: editor worker, its fetch, and the inlined codicon font only', () => {
    expect(directive('worker-src')).toBe('worker-src blob:');
    expect(directive('connect-src')).toBe('connect-src vscode-resource:');
    expect(directive('font-src')).toBe('font-src data:');
    expect(directive('default-src')).toBe("default-src 'none'");
  });

  // Regression: the body editor bundle lives in dist/, which was not a local
  // resource root, so the webview never loaded it and fell back to a textarea.
  it('dist/ is a webview resource root and the bundle files ship in the VSIX', () => {
    const panel = fs.readFileSync(path.join(root, 'src/ui/editorPanel.ts'), 'utf8');
    expect(panel).toMatch(/localResourceRoots(?::| =) \[[^\]]*'media'\)[^\]]*'dist'\)/);
    const ignore = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8').split('\n');
    for (const f of ['!dist/bodyEditor.js', '!dist/bodyEditor.css', '!dist/editorWorker.js']) expect(ignore).toContain(f);
  });
});
