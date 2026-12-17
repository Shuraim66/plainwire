import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Guard against white native form controls in dark themes (WS load Message template, 2026-12-18).
const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('webview form controls follow the VS Code theme', () => {
  const base = read('media/base.css');

  it('base.css sets color-scheme per theme kind', () => {
    expect(base).toMatch(/:root\s*\{\s*color-scheme:\s*dark;/);
    expect(base).toMatch(/body\.vscode-light, body\.vscode-high-contrast-light\s*\{\s*color-scheme:\s*light;/);
  });

  it('base.css gives every textarea/select/text input a theme-variable background at zero specificity', () => {
    const rule = base.match(/:where\(textarea, select, input:not\([^)]*\)\)\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toContain('background: var(--input)');
    expect(rule![1]).toContain('color: var(--input-fg)');
    expect(rule![1]).toContain('border: 1px solid var(--input-border)');
    expect(base).toMatch(/--input: var\(--vscode-input-background/);
  });

  it('load panel styles its textarea with theme variables', () => {
    const css = read('media/load.css');
    const rule = css.match(/\.field textarea\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/background: var\(--vscode-input-background/);
    expect(rule![1]).toMatch(/color: var\(--vscode-input-foreground/);
  });

  it('every webview with form controls loads base.css', () => {
    expect(read('src/ui/loadPanel.ts')).toContain("u('base.css')");
    expect(read('src/ui/editorPanel.ts')).toContain("'media', 'base.css'");
    expect(read('src/ui/runnerPanel.ts')).toContain("css('base.css')");
    expect(read('src/ui/importReport.ts')).toContain("media('base.css')");
  });

  it('no webview CSS hard-codes a white control background', () => {
    for (const f of ['base.css', 'editor.css', 'load.css', 'runner.css', 'import.css']) {
      const css = read('media/' + f);
      expect(css, f).not.toMatch(/background(-color)?:\s*(#fff\b|#ffffff\b|white\b)/i);
    }
  });
});
