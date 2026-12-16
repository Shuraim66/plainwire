/**
 * Plainwire MCP server: JSON-RPC 2.0 over stdio, newline-delimited (MCP
 * stdio transport). No SDK dependency. Entry point: dist/mcp.js, started by
 * the stable shim (see setup.ts) or `node dist/mcp.js --workspace <dir>`.
 * stdout carries protocol messages only; diagnostics go to stderr.
 */
import * as path from 'node:path';
import * as fs from 'node:fs';
import { PlainwireTools, TOOL_DEFS, McpConfig } from './tools';
import { DEFAULT_REQUESTS_FOLDER } from '../model/folder';
import { isInside } from '../model/safefs';
import { setProxyConfig } from '../http/proxy';

export const SERVER_INFO = { name: 'plainwire', version: '0.1.0' };
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

type Msg = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

export function parseArgs(argv: string[], cwd = process.cwd()): McpConfig {
  const get = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const root = path.resolve(cwd, get('--workspace') ?? '.');
  const folder = get('--requests-folder') ?? DEFAULT_REQUESTS_FOLDER;
  let apiDir = path.resolve(root, folder);
  if (path.isAbsolute(folder) || !isInside(root, apiDir) || apiDir === root) apiDir = path.resolve(root, DEFAULT_REQUESTS_FOLDER);
  const allowHosts: string[] = [];
  const bypass: string[] = [];
  argv.forEach((a, i) => {
    if (a === '--allow-host' && argv[i + 1]) allowHosts.push(argv[i + 1]);
    if (a === '--proxy-bypass' && argv[i + 1]) bypass.push(...argv[i + 1].split(','));
  });
  // Proxy: --proxy URL, else HTTPS_PROXY / HTTP_PROXY / ALL_PROXY / NO_PROXY unless --no-proxy-env.
  const proxy = { url: get('--proxy'), bypass, useEnv: !argv.includes('--no-proxy-env') };
  return { root, apiDir, env: get('--env'), allowHosts, proxy };
}

export class McpServer {
  constructor(private tools: PlainwireTools) {}

  async handle(m: Msg): Promise<object | undefined> {
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: m.id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: m.id ?? null, error: { code, message } });
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return fail(-32600, 'Invalid request');
    const isNotification = m.id === undefined;
    switch (m.method) {
      case 'initialize': {
        const want = String(m.params?.protocolVersion ?? '');
        return reply({ protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO,
          instructions: 'Plainwire API requests in this workspace. HTTP/GraphQL: run_request, run_collection. WebSocket, SSE, Socket.IO, gRPC: open_stream, then stream_send / stream_read / stream_close. Secrets are masked; only loopback and allowlisted hosts are contacted.' });
      }
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: TOOL_DEFS });
      case 'tools/call': {
        const name = String(m.params?.name ?? '');
        const args = (m.params?.arguments && typeof m.params.arguments === 'object' ? m.params.arguments : {}) as Record<string, unknown>;
        const r = await this.tools.call(name, args);
        return reply({ content: [{ type: 'text', text: r.text }], isError: r.isError });
      }
      default:
        if (isNotification) return undefined;
        return fail(-32601, `Method not found: ${this.tools.redactor.redact(m.method)}`);
    }
  }

  /** Serve newline-delimited JSON-RPC on the given streams. */
  serve(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): void {
    let buf = '';
    let chain = Promise.resolve();
    input.setEncoding?.('utf8');
    // Client went away: close every stream session so the process can exit.
    input.on('end', () => this.tools.streams.disposeAll());
    input.on('close', () => this.tools.streams.disposeAll());
    input.on('data', (chunk: string) => {
      buf += chunk;
      if (buf.length > 10 * 1024 * 1024) buf = '';
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        chain = chain.then(async () => {
          let m: Msg;
          try { m = JSON.parse(line); } catch { output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'); return; }
          const r = await this.handle(m).catch((e) => ({ jsonrpc: '2.0', id: m.id ?? null, error: { code: -32603, message: this.tools.redactor.redact(String(e?.message ?? e)) } }));
          if (r && m.id !== undefined) output.write(JSON.stringify(r) + '\n');
        });
      }
    });
  }
}

export function main(argv = process.argv.slice(2)): void {
  const cfg = parseArgs(argv);
  setProxyConfig(cfg.proxy);
  if (!fs.existsSync(cfg.root)) { process.stderr.write(`plainwire mcp: workspace not found: ${cfg.root}\n`); process.exit(2); }
  new McpServer(new PlainwireTools(cfg)).serve(process.stdin, process.stdout);
}

if (require.main === module) main();
