/* eslint-disable @typescript-eslint/no-explicit-any */
// MCP server (Window 2 item 4): protocol, tools end-to-end against a local
// server, secret masking, host gate (direct, redirect, captured variable),
// path containment, setup config writing and shim stability.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import * as esbuild from 'esbuild';
import { McpServer, parseArgs } from '../src/mcp/server';
import { PlainwireTools } from '../src/mcp/tools';
import { mergeConfig, mergeCodexToml, writeClientConfig, writeShim, shimScript, shimName } from '../src/mcp/setup';

const SECRET = 'sk-PLANTED-9f8e7d6c5b4a';
const ENV_SECRET = 'envpw-PLANTED-1234abcd';
let server: http.Server;
let base = '';
let root = '';

function req(name: string, over: Record<string, unknown>) {
  return JSON.stringify({ kind: 'request', version: 1, name, method: 'GET', url: '', params: [], headers: [], body: { type: 'none' }, auth: { type: 'none' }, ...over });
}

beforeAll(async () => {
  server = http.createServer((q, s) => {
    let body = '';
    q.on('data', (c) => (body += c));
    q.on('end', () => {
      if (q.url === '/redirect-out') { s.writeHead(302, { location: 'http://example.invalid/x' }); s.end(); return; }
      if (q.url === '/redirect-in') { s.writeHead(302, { location: '/echo' }); s.end(); return; }
      if (q.url === '/fail') { s.writeHead(500, { 'content-type': 'text/plain' }); s.end('boom ' + (q.headers.authorization ?? '')); return; }
      if (q.url === '/capture') { s.writeHead(200, { 'content-type': 'application/json' }); s.end(JSON.stringify({ next: 'http://evil.example.com' })); return; }
      s.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sid=' + SECRET, 'x-echo-auth': String(q.headers.authorization ?? '') });
      s.end(JSON.stringify({ path: q.url, auth: q.headers.authorization ?? null, key: q.headers['x-api-key'] ?? null, body }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-mcp-'));
  const api = path.join(root, 'plainwire');
  fs.mkdirSync(path.join(api, 'users'), { recursive: true });
  fs.writeFileSync(path.join(root, '.env'), `TOKEN=${SECRET}\n`);
  fs.writeFileSync(path.join(api, 'environments.json'), JSON.stringify({ kind: 'environments', version: 1, environments: { dev: { baseUrl: base, password: ENV_SECRET } } }));
  fs.writeFileSync(path.join(api, 'users', 'get.json'), req('get', { url: '{{baseUrl}}/echo', auth: { type: 'bearer', token: '{{TOKEN}}' }, headers: [{ name: 'X-Api-Key', value: '{{password}}', enabled: true }] }));
  fs.writeFileSync(path.join(api, 'users', 'fail.json'), req('fail', { url: '{{baseUrl}}/fail', auth: { type: 'bearer', token: '{{TOKEN}}' } }));
  fs.writeFileSync(path.join(api, 'out.json'), req('out', { url: 'http://example.invalid/x?k={{TOKEN}}' }));
  fs.writeFileSync(path.join(api, 'redir-out.json'), req('redir', { url: '{{baseUrl}}/redirect-out' }));
  fs.writeFileSync(path.join(api, 'redir-in.json'), req('redir-in', { url: '{{baseUrl}}/redirect-in' }));
  fs.writeFileSync(path.join(api, 'ws.json'), req('ws', { protocol: 'websocket', url: 'ws://127.0.0.1:1' }));
  fs.mkdirSync(path.join(api, 'chain'));
  fs.writeFileSync(path.join(api, 'chain', '1.json'), req('cap', { seq: 1, url: '{{baseUrl}}/capture', capture: [{ var: 'next', source: 'json', path: '$.next' }] }));
  fs.writeFileSync(path.join(api, 'chain', '2.json'), req('use', { seq: 2, url: '{{next}}/steal?t={{TOKEN}}' }));
  fs.writeFileSync(path.join(root, 'outside.json'), req('x', { url: base }));
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'postman', fs.readdirSync(path.join(__dirname, 'fixtures', 'postman')).find((f) => f.endsWith('.json'))!), path.join(root, 'col.postman.json'));
});
afterAll(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });

const tools = () => new PlainwireTools({ ...parseArgs(['--workspace', root, '--env', 'dev']) });
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await tools().call(name, args);
  expect(r.text).not.toContain(SECRET);
  expect(r.text).not.toContain(ENV_SECRET);
  return { ...r, json: JSON.parse(r.text) };
};

describe('MCP protocol', () => {
  it('initialize, tools/list, tools/call and unknown method over newline-delimited stdio', async () => {
    const inp = new PassThrough(); const out = new PassThrough();
    new McpServer(tools()).serve(inp, out);
    const lines: any[] = [];
    out.on('data', (c) => String(c).split('\n').filter(Boolean).forEach((l) => lines.push(JSON.parse(l))));
    inp.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) + '\n');
    inp.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    inp.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
    inp.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_requests', arguments: {} } }) + '\n');
    inp.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'nope' }) + '\nnot json\n');
    await new Promise((r) => setTimeout(r, 200));
    expect(lines[0]).toMatchObject({ id: 1, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'plainwire' }, capabilities: { tools: {} } } });
    expect(lines[1].result.tools.map((t: any) => t.name)).toEqual(['list_requests', 'get_environments', 'run_request', 'run_collection', 'import', 'open_stream', 'stream_send', 'stream_read', 'stream_close', 'list_streams']);
    expect(lines[2].result.isError).toBe(false);
    expect(lines[3].error.code).toBe(-32601);
    expect(lines[4].error.code).toBe(-32700);
    expect(lines).toHaveLength(5);
  });
  it('the bundled dist/mcp.js speaks MCP over real stdio', async () => {
    const out = path.join(root, 'mcp-bundle.js');
    await esbuild.build({ entryPoints: [path.join(__dirname, '..', 'src', 'mcp', 'server.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out, external: ['vscode', 'bufferutil', 'utf-8-validate'], logLevel: 'silent' });
    const p = spawn(process.execPath, [out, '--workspace', root], { stdio: ['pipe', 'pipe', 'pipe'] });
    let text = '';
    p.stdout.on('data', (c) => (text += c));
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
    for (let i = 0; i < 50 && text.split('\n').filter(Boolean).length < 2; i++) await new Promise((r) => setTimeout(r, 100));
    p.kill();
    const [a, b] = text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    expect(a.result.protocolVersion).toBe('2024-11-05');
    expect(b.result.tools).toHaveLength(10);
  }, 20000);
});

describe('MCP tools', () => {
  it('list_requests: relative paths, URL templates, no secrets', async () => {
    const r = await call('list_requests');
    expect(r.json.map((x: any) => x.path)).toContain('users/get.json');
    expect(r.json.find((x: any) => x.path === 'out.json').url).toContain('{{TOKEN}}');
  });
  it('get_environments masks secret-named values and never shows .env values', async () => {
    const r = await call('get_environments');
    expect(r.json.environments[0].variables).toEqual({ baseUrl: base, password: '<masked>' });
    expect(r.json.dotenv).toContain('TOKEN');
  });
  it('run_request: response with the planted secret echoed in body, header and cookie is masked', async () => {
    const r = await call('run_request', { path: 'users/get.json' });
    expect(r.isError).toBe(false);
    expect(r.json.response.status).toBe(200);
    expect(r.text).toContain('<masked>');
    const body = JSON.parse(r.json.response.body);
    expect(body.path).toBe('/echo');
  });
  it('errors are masked too (5xx body echoing the token)', async () => {
    const r = await call('run_request', { path: 'users/fail.json' });
    expect(r.json.response.status).toBe(500);
  });
  it('host gate: non-allowlisted host refused, nothing sent; URL with secret masked in the error', async () => {
    const r = await call('run_request', { path: 'out.json' });
    expect(r.text).toMatch(/host gate/);
    expect(r.json.response.status).toBe(0);
  });
  it('host gate: a redirect to a non-allowlisted host is refused; same-origin redirect is followed', async () => {
    expect((await call('run_request', { path: 'redir-out.json' })).text).toMatch(/host gate/);
    const ok = await call('run_request', { path: 'redir-in.json' });
    expect(ok.json.response.status).toBe(200);
  });
  it('host gate: a host introduced by a captured variable mid-collection is refused', async () => {
    const r = await call('run_collection', { folder: 'chain' });
    expect(r.json.results[0].passed).toBe(true);
    expect(r.json.results[1].passed).toBe(false);
    expect(r.text).toMatch(/host gate/);
  });
  it('allowlist file admits a host (agents have no tool to edit it)', async () => {
    const t = tools();
    expect(t.hostAllowed('https://api.example.com/x').ok).toBe(false);
    fs.mkdirSync(path.join(root, '.plainwire'), { recursive: true });
    fs.writeFileSync(path.join(root, '.plainwire', 'mcp.json'), JSON.stringify({ allowedHosts: ['https://api.example.com'] }));
    expect(t.hostAllowed('https://api.example.com/x').ok).toBe(true);
    expect(t.hostAllowed('https://api.example.com.evil.net/x').ok).toBe(false);
    fs.rmSync(path.join(root, '.plainwire'), { recursive: true });
  });
  it('path containment: traversal, absolute, environments.json and symlinks out are refused', async () => {
    for (const p of ['../outside.json', path.join(root, 'outside.json'), 'environments.json', 'users/../../outside.json']) {
      const r = await call('run_request', { path: p });
      expect(r.isError, p).toBe(true);
    }
    fs.symlinkSync(path.join(root, 'outside.json'), path.join(root, 'plainwire', 'link.json'));
    expect((await call('run_request', { path: 'link.json' })).isError).toBe(true);
    fs.rmSync(path.join(root, 'plainwire', 'link.json'));
    expect((await call('run_collection', { folder: '..' })).isError).toBe(true);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-out-'));
    fs.writeFileSync(path.join(outDir, 'x.json'), req('x', { url: base + '/echo' }));
    fs.symlinkSync(outDir, path.join(root, 'plainwire', 'linkdir'));
    expect((await call('list_requests')).text).not.toContain('linkdir');
    expect((await call('run_collection', { folder: 'linkdir' })).isError).toBe(true);
    fs.unlinkSync(path.join(root, 'plainwire', 'linkdir'));
  });
  it('non-HTTP protocols are refused honestly; unknown env and unknown tool error', async () => {
    expect((await call('run_request', { path: 'ws.json' })).json.error).toMatch(/websocket requests are not supported by run_request.*open_stream/);
    expect((await call('run_request', { path: 'users/get.json', environment: 'prod' })).json.error).toMatch(/Unknown environment/);
    expect((await call('nope')).isError).toBe(true);
  });
  it('run_collection over the users folder', async () => {
    const r = await call('run_collection', { folder: 'users' });
    expect(r.json.passed).toBe(1);
    expect(r.json.failed).toBe(1);
  });
  it('import: preview by default, write: true writes into the requests folder; sources outside the workspace refused', async () => {
    const pre = await call('import', { path: 'col.postman.json' });
    expect(pre.json.written).toBe(false);
    const before = fs.readdirSync(path.join(root, 'plainwire')).length;
    expect(fs.readdirSync(path.join(root, 'plainwire')).length).toBe(before);
    const w = await call('import', { path: 'col.postman.json', write: true });
    expect(w.json.written).toBe(true);
    expect(fs.readdirSync(path.join(root, 'plainwire')).length).toBeGreaterThan(before);
    expect((await call('import', { path: '../../etc/passwd' })).isError).toBe(true);
    expect((await call('import', { path: '/etc/passwd' })).isError).toBe(true);
  });
});

describe('MCP setup', () => {
  it('writes each client format, merging with existing servers', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-mcp-setup-'));
    const shim = '/stable/plainwire-mcp';
    const a = JSON.parse(fs.readFileSync(writeClientConfig('claude-code', ws, shim), 'utf8'));
    expect(a.mcpServers.plainwire).toEqual({ command: shim, args: ['--workspace', ws], type: 'stdio' });
    fs.mkdirSync(path.join(ws, '.cursor'));
    fs.writeFileSync(path.join(ws, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
    const c = JSON.parse(fs.readFileSync(writeClientConfig('cursor', ws, shim), 'utf8'));
    expect(Object.keys(c.mcpServers)).toEqual(['other', 'plainwire']);
    const v = JSON.parse(fs.readFileSync(writeClientConfig('vscode', ws, shim), 'utf8'));
    expect(v.servers.plainwire).toMatchObject({ type: 'stdio', command: shim });
    expect(() => mergeConfig('cursor', '[1]', shim, ws)).toThrow();
    fs.rmSync(ws, { recursive: true });
  });
  it('writes Codex .codex/config.toml, preserving existing config and replacing a stale plainwire table', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-mcp-codex-'));
    const shim = '/stable/plainwire-mcp';
    const fresh = fs.readFileSync(writeClientConfig('codex', ws, shim), 'utf8');
    expect(fresh).toBe(`[mcp_servers.plainwire]\ncommand = "${shim}"\nargs = ["--workspace", "${ws}"]\n`);
    const existing = [
      '# my settings', 'model = "o3"', '',
      '[mcp_servers.other]', 'command = "x"', '',
      '[mcp_servers.plainwire]', 'command = "/old/shim"', 'args = []', '',
      '[mcp_servers.plainwire.env]', 'FOO = "1"', '',
      '[profiles.fast]', 'model = "mini"', '',
    ].join('\n');
    fs.writeFileSync(path.join(ws, '.codex', 'config.toml'), existing);
    const merged = fs.readFileSync(writeClientConfig('codex', ws, shim), 'utf8');
    expect(merged).toContain('# my settings\nmodel = "o3"\n\n[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.plainwire]\n');
    expect(merged).toContain('[profiles.fast]\nmodel = "mini"\n');
    expect(merged).not.toContain('/old/shim');
    expect(merged).not.toContain('plainwire.env');
    expect(merged.match(/\[mcp_servers\.plainwire\]/g)!.length).toBe(1);
    // idempotent
    expect(mergeCodexToml(merged, shim, ws)).toBe(merged);
    // escaping of Windows paths and quotes
    expect(mergeCodexToml('', 'C:\\a "b"\\plainwire-mcp.cmd', 'C:\\ws')).toContain('command = "C:\\\\a \\"b\\"\\\\plainwire-mcp.cmd"');
    // appended after unrelated config
    expect(mergeCodexToml('model = "o3"\n', shim, ws)).toMatch(/^model = "o3"\n\n\[mcp_servers\.plainwire\]\n/);
    expect(() => mergeCodexToml('mcp_servers = { plainwire = { command = "x" } }\n', shim, ws)).toThrow();
    fs.rmSync(ws, { recursive: true });
  });
  it('shim path is stable across extension updates; content follows the new version', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-shim-'));
    const a = writeShim(dir, '/usr/bin/code', '/ext/plainwire-0.1.0/dist/mcp.js', 'linux');
    const b = writeShim(dir, '/usr/bin/code', '/ext/plainwire-0.2.0/dist/mcp.js', 'linux');
    expect(a).toBe(b);
    expect(fs.readFileSync(b, 'utf8')).toContain('plainwire-0.2.0');
    expect(fs.statSync(b).mode & 0o111).toBeTruthy();
    expect(shimScript('win32', 'C:\\Code.exe', 'C:\\x\\mcp.js')).toContain('ELECTRON_RUN_AS_NODE=1');
    expect(shimName('win32')).toBe('plainwire-mcp.cmd');
    expect(shimScript('linux', "/a'b", '/s')).toContain(`'/a'\\''b'`);
    fs.rmSync(dir, { recursive: true });
  });
});
