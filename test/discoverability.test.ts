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
  it('every command is in a menu, a tree item click, or offered by a visible command (no palette-only features)', () => {
    const viaClick = ['plainwire.openRequest', 'plainwire.activity.open'];
    const viaLicenseStatus = ['plainwire.enterLicense', 'plainwire.removeLicense'];
    const hidden = (pkg.contributes.commands as { command: string }[]).map((c) => c.command).filter((c) => !inMenus(c) && !viaClick.includes(c) && !viaLicenseStatus.includes(c));
    expect(hidden).toEqual([]);
  });
  it('README and the listing description mention each feature area', () => {
    const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
    for (const w of ['GraphQL', 'WebSocket', 'Server-Sent Events', 'Socket.IO', 'gRPC', 'Thunder Client', 'Postman', 'Insomnia', 'Bruno', 'HAR', 'OpenAPI', 'cURL', '.http', 'OAuth2', 'AWS SigV4', 'Digest', 'NTLM', 'Scripts', 'Collection runner', 'Load testing', 'Mock server', 'MCP', 'Proxy', 'CLI']) expect(readme, w).toContain(w);
    for (const w of ['GraphQL', 'gRPC', 'load testing', 'mock server', 'MCP', 'proxy', 'Insomnia', 'Bruno', 'HAR', 'CLI']) expect(pkg.description, w).toContain(w);
    expect(readme).not.toMatch(/\u2014/);
    expect(pkg.description).not.toMatch(/\u2014/);
  });
});
