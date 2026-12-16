// Principle: every feature is reachable from something on screen (view toolbar, "..." menu,
// context menu, welcome view or editor UI), not only from the Command Palette.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const menus = pkg.contributes.menus as Record<string, { command: string; when?: string; group?: string }[]>;
const inMenus = (cmd: string) => Object.entries(menus).filter(([k]) => k !== 'commandPalette').some(([, v]) => v.some((e) => e.command === cmd));

describe('discoverability', () => {
  it('Set up MCP is a visible button on the Requests view toolbar and in the welcome view', () => {
    const t = menus['view/title'].find((e) => e.command === 'plainwire.setupMcp' && /^navigation/.test(e.group ?? ''));
    expect(t?.when).toBe('view == plainwire.requests');
    expect(pkg.contributes.commands.find((c: { command: string }) => c.command === 'plainwire.setupMcp').icon).toBeTruthy();
    expect(pkg.contributes.viewsWelcome.find((w: { view: string }) => w.view === 'plainwire.requests').contents).toContain('command:plainwire.setupMcp');
  });
  it('setupMcp is in a menu', () => {
    expect(inMenus('plainwire.setupMcp')).toBe(true);
  });
});
