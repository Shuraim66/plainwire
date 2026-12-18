/**
 * "Plainwire: Set up MCP" (no vscode import; the command wraps these).
 * A shim at a stable path (the extension's global storage) starts the
 * current extension's dist/mcp.js with the editor's own runtime
 * (ELECTRON_RUN_AS_NODE). Client configs point at the shim, and every
 * activation rewrites it, so configs survive extension updates.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export type McpClient = 'claude-code' | 'cursor' | 'vscode' | 'codex';
export const CLIENT_FILES: Record<McpClient, string> = { 'claude-code': '.mcp.json', cursor: path.join('.cursor', 'mcp.json'), vscode: path.join('.vscode', 'mcp.json'), codex: path.join('.codex', 'config.toml') };

/** TOML basic string. */
function tomlStr(s: string): string {
  // eslint-disable-next-line no-control-regex
  return '"' + s.replace(/[\\"\u0000-\u001f\u007f]/g, (c) => {
    const m: Record<string, string> = { '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' };
    return m[c] ?? '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0');
  }) + '"';
}

/** True when a TOML table header line names mcp_servers.plainwire or one of its subtables. */
function isPlainwireHeader(line: string): boolean {
  const m = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
  if (!m) return false;
  const parts = m[1].split('.').map((x) => x.trim().replace(/^(["'])(.*)\1$/, '$2'));
  return parts[0] === 'mcp_servers' && parts[1] === 'plainwire';
}

/**
 * Merge [mcp_servers.plainwire] into a Codex config.toml text. Everything else
 * (other servers, top-level keys, comments) is kept byte for byte; an existing
 * plainwire table and its subtables are replaced in place.
 */
export function mergeCodexToml(existing: string | undefined, shim: string, workspace: string): string {
  const block = `[mcp_servers.plainwire]\ncommand = ${tomlStr(shim)}\nargs = [${tomlStr('--workspace')}, ${tomlStr(workspace)}]\n`;
  const text = (existing ?? '').replace(/\r\n/g, '\n');
  if (/^\s*mcp_servers\s*=|^\s*mcp_servers\.plainwire\s*[.=]/m.test(text)) throw new Error('config.toml defines mcp_servers inline; add [mcp_servers.plainwire] by hand');
  const lines = text.split('\n');
  const out: string[] = [];
  let inside = false, insertAt = -1;
  for (const line of lines) {
    if (/^\s*\[/.test(line)) {
      if (isPlainwireHeader(line)) { if (insertAt < 0) insertAt = out.length; inside = true; continue; }
      inside = false;
    }
    if (!inside) out.push(line);
  }
  if (insertAt >= 0) {
    out.splice(insertAt, 0, ...block.split('\n').slice(0, -1), '');
    return out.join('\n').replace(/\n*$/, '\n');
  }
  const body = out.join('\n').replace(/\n*$/, '');
  return (body ? body + '\n\n' : '') + block;
}

export function shimName(platform = process.platform): string {
  return platform === 'win32' ? 'plainwire-mcp.cmd' : 'plainwire-mcp';
}

export function shimScript(platform: string, runtime: string, serverJs: string): string {
  if (platform === 'win32') return `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${runtime}" "${serverJs}" %*\r\n`;
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh\n# Plainwire MCP shim: rewritten on every extension activation.\nELECTRON_RUN_AS_NODE=1 exec ${q(runtime)} ${q(serverJs)} "$@"\n`;
}

/** Write (or refresh) the shim; returns its stable path. Only rewrites when the content changed. */
export function writeShim(dir: string, runtime: string, serverJs: string, platform = process.platform): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, shimName(platform));
  const text = shimScript(platform, runtime, serverJs);
  let cur: string | undefined;
  try { cur = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
  if (cur !== text) fs.writeFileSync(file, text, { mode: 0o755 });
  if (platform !== 'win32') fs.chmodSync(file, 0o755);
  return file;
}

/** Merge the plainwire server into a client config text (other servers untouched). Throws on unparsable JSON. */
export function mergeConfig(client: McpClient, existing: string | undefined, shim: string, workspace: string): string {
  let j: Record<string, unknown> = {};
  if (existing && existing.trim()) {
    const v = JSON.parse(existing);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('existing MCP config is not a JSON object');
    j = v;
  }
  const key = client === 'vscode' ? 'servers' : 'mcpServers';
  const servers = (j[key] && typeof j[key] === 'object' ? j[key] : {}) as Record<string, unknown>;
  const entry: Record<string, unknown> = { command: shim, args: ['--workspace', workspace] };
  if (client === 'vscode') entry.type = 'stdio';
  if (client === 'claude-code') entry.type = 'stdio';
  j[key] = { ...servers, plainwire: entry };
  return JSON.stringify(j, null, 2) + '\n';
}

/** Write the client config inside the workspace; returns the file written. */
export function writeClientConfig(client: McpClient, workspace: string, shim: string): string {
  const file = path.join(workspace, CLIENT_FILES[client]);
  let existing: string | undefined;
  try { existing = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
  const text = client === 'codex' ? mergeCodexToml(existing, shim, workspace) : mergeConfig(client, existing, shim, workspace);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
