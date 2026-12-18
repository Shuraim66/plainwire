import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { writeShim, shimName, writeClientConfig, CLIENT_FILES, McpClient } from './mcp/setup';
import * as vscode from 'vscode';
import { ActivityLog } from './ui/activityView';
import { reimportWarning } from './ui/importReportView';
import { ActivityEntry } from './model/activity';
import { preRunLoader } from './prerun/load';
import { FOLDER_FILE, resolveInherited } from './model/folderSettings';
import { exportHttpFile, exportOpenApi, exportPostman } from './exporters/export';
import { loadExportTree } from './exporters/load';
import { dump as dumpYaml } from 'js-yaml';
import { ApiRequest, isStreaming, newRequest, newStreamRequest, parseNewRequestName } from './model/schema';
import { createFolder, createRequestFile, flattenRequests, FolderNode, readRequest, renameFolder, renameRequestFile, RequestNode } from './model/store';
import { importPath, importPathAsync } from './importers';
import { formatSyncPlan, syncOpenApi } from './importers/sync';
import { describeLicense, LicenseState, verifyLicense } from './licensing/license';
import { thunderCandidateDirs } from './importers/thunder';
import { applyBaseUrl, countRequests, ImportResult, relativeBaseUrls } from './importers/types';
import { appendDotenv, formatReport, planImports, writeImport } from './importers/writer';
import { RunItem } from './runner/runner';
import { sendRequest } from './http/send';
import { uploadReader } from './ui/uploads';
import { runIterations, IterationSummary, MAX_ITERATIONS, MAX_PARALLEL } from './runner/iterations';
import { dataKind, DataFileError, MAX_DATA_BYTES, parseDataFile } from './runner/data';
import { htmlReport } from './runner/htmlReport';
import { MockRoute, routesFromOpenApi, routesFromRequests } from './mock/routes';
import { MockServer, startMockServer } from './mock/server';
import { loadOpenApiSpec } from './importers/openapi';
import { sessionTokenCache } from './auth/oauth2';
import { sessionRedactor } from './security/redact';
import { SNIPPET_LANGS, SnippetLang, toSnippet } from './snippets';
import { confirmHosts, getTrustedHosts, setTrustedHosts } from './ui/hostGate';
import { authCodeOptions, refreshTokenStore } from './ui/authCodeHost';
import { BUILTIN_TRUSTED_HOSTNAMES, collectUntrusted } from './security/hostTrust';
import { EnvManager } from './ui/env';
import { isVariableSource } from './model/environments';
import { RequestPanel, REQUEST_VIEW_TYPE, setActivityLog, getActivityLog } from './ui/editorPanel';
import { restoreTarget } from './ui/restore';
import { assertSafeTarget, isInside } from './model/safefs';
import { CurlParseError, parseCurl, scrubCurlSecrets } from './curl';
import { looksSecret, parseDotenv, VarMap } from './model/variables';
import { DEFAULT_REQUESTS_FOLDER, LEGACY_REQUESTS_FOLDER, migrateLegacyFolder, pickFolderSetting, shouldOfferMigration } from './model/folder';
import { RunnerPanel } from './ui/runnerPanel';
import { initProxy } from './ui/proxySettings';
import { initCookieStore, jarFor, manageCookies } from './ui/cookieStore';
import { Node, RequestTree } from './ui/tree';
import { RequestTreeDnd } from './ui/treeDnd';
import { addVariable, createEnvironment, deleteEnvironment, deleteVariable, editVariable, EnvNode, EnvTree, moveVariable, renameEnvironment } from './ui/envView';

let warnedFolder = false;

function explicit(cfg: vscode.WorkspaceConfiguration, key: string): string | undefined {
  const i = cfg.inspect<string>(key);
  return i?.workspaceFolderValue ?? i?.workspaceValue ?? i?.globalValue;
}

function configuredFolder(cfg: vscode.WorkspaceConfiguration): string {
  return pickFolderSetting(explicit(cfg, 'requestsFolder'), explicit(cfg, 'folder'));
}

const MIGRATION_KEY = 'plainwire.legacyApiMigrationOffered';

async function offerLegacyMigration(ctx: vscode.ExtensionContext, refresh: () => void): Promise<void> {
  const ws = vscode.workspace.workspaceFolders?.[0];
  if (!ws || ctx.workspaceState.get<boolean>(MIGRATION_KEY)) return;
  const cfg = vscode.workspace.getConfiguration('plainwire');
  if (explicit(cfg, 'requestsFolder') || explicit(cfg, 'folder')) return;
  const root = ws.uri.fsPath;
  if (!shouldOfferMigration(root, DEFAULT_REQUESTS_FOLDER)) return;
  await ctx.workspaceState.update(MIGRATION_KEY, true);
  const move = `Move api/ to ${DEFAULT_REQUESTS_FOLDER}/`;
  const keep = 'Keep using api/';
  const pick = await vscode.window.showInformationMessage(
    `Plainwire now stores requests in ${DEFAULT_REQUESTS_FOLDER}/ by default. Found existing Plainwire requests in api/. Move them, or keep using api/?`,
    move,
    keep,
  );
  try {
    if (pick === move) {
      migrateLegacyFolder(root, DEFAULT_REQUESTS_FOLDER);
      void vscode.window.showInformationMessage(`Plainwire: moved api/ to ${DEFAULT_REQUESTS_FOLDER}/. Update any scripts that run "plainwire run api".`);
    } else if (pick === keep) {
      await cfg.update('requestsFolder', LEGACY_REQUESTS_FOLDER, vscode.ConfigurationTarget.Workspace);
    }
  } catch (e) {
    void vscode.window.showErrorMessage(`Plainwire: could not move api/: ${e instanceof Error ? e.message : String(e)}`);
  }
  refresh();
}

function paths(): { root: string; apiDir: string } | undefined {
  const ws = vscode.workspace.workspaceFolders?.[0];
  if (!ws) return undefined;
  const cfg = vscode.workspace.getConfiguration('plainwire');
  const folder = configuredFolder(cfg);
  const root = ws.uri.fsPath;
  let apiDir = path.resolve(root, folder);
  // The setting can come from a committed .vscode/settings.json: never let it
  // point outside the workspace.
  if (path.isAbsolute(folder) || !isInside(root, apiDir) || apiDir === path.resolve(root)) {
    if (!warnedFolder) {
      warnedFolder = true;
      void vscode.window.showWarningMessage(`Plainwire: setting plainwire.requestsFolder="${folder}" points outside the workspace; using "${DEFAULT_REQUESTS_FOLDER}" instead.`);
    }
    apiDir = path.resolve(root, DEFAULT_REQUESTS_FOLDER);
  }
  return { root, apiDir };
}

function requirePaths(): { root: string; apiDir: string } | undefined {
  const p = paths();
  if (!p) void vscode.window.showWarningMessage('Plainwire: open a folder or workspace first. Requests are stored as files inside it.');
  return p;
}

export function activate(ctx: vscode.ExtensionContext): void {
  const out = vscode.window.createOutputChannel('Plainwire');
  const env = new EnvManager(ctx, paths);
  const tree = new RequestTree(() => paths()?.apiDir, ctx.extensionUri);
  const view = vscode.window.createTreeView('plainwire.requests', {
    treeDataProvider: tree,
    showCollapseAll: true,
    canSelectMany: true,
    dragAndDropController: new RequestTreeDnd(() => paths()?.apiDir, () => tree.refresh()),
  });
  ctx.subscriptions.push(out, env, view);
  // Request tabs open before a window reload come back, attached to their files.
  ctx.subscriptions.push(vscode.window.registerWebviewPanelSerializer(REQUEST_VIEW_TYPE, {
    deserializeWebviewPanel: async (panel, state) => {
      const p = paths();
      RequestPanel.restore(ctx, env, panel, restoreTarget(state, p?.root, p?.apiDir));
    },
  }));
  initProxy(ctx, out);
  const cookies = initCookieStore(ctx.secrets);
  ctx.subscriptions.push({ dispose: () => void cookies.flushAll() });
  ctx.subscriptions.push(vscode.commands.registerCommand('plainwire.manageCookies', () => manageCookies(cookies, env.active)));

  // Refresh tree + open editors when files change on disk (git checkout, edits, etc).
  const setupWatcher = () => {
    const p = paths();
    if (!p) return undefined;
    const rel = path.relative(p.root, p.apiDir).split(path.sep).join('/');
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(p.root, `${rel}/**`));
    let timer: NodeJS.Timeout | undefined;
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(() => tree.refresh(), 150);
    };
    // Variable sources (environments.json, .env, .env.<name>): re-resolve {{vars}} in open editors.
    const varsChanged = (u: vscode.Uri) => {
      if (isVariableSource(p.root, p.apiDir, u.fsPath)) env.notifyChanged();
    };
    w.onDidCreate((u) => {
      varsChanged(u);
      bump();
    });
    w.onDidDelete((u) => {
      RequestPanel.onFileDeleted(u.fsPath);
      varsChanged(u);
      bump();
    });
    w.onDidChange((u) => {
      RequestPanel.onFileChanged(u.fsPath);
      varsChanged(u);
      bump();
    });
    const dot = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(p.root, '.env*'));
    dot.onDidCreate(varsChanged);
    dot.onDidChange(varsChanged);
    dot.onDidDelete(varsChanged);
    return { dispose: () => { w.dispose(); dot.dispose(); } };
  };
  let watcher = setupWatcher();
  // Saves from a VS Code editor also refresh variables (covers watcher-excluded paths).
  ctx.subscriptions.push(vscode.workspace.onDidSaveTextDocument((d) => {
    const p = paths();
    if (p && isVariableSource(p.root, p.apiDir, d.uri.fsPath)) env.notifyChanged();
  }));
  ctx.subscriptions.push({ dispose: () => watcher?.dispose() });
  ctx.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('plainwire.folder') || e.affectsConfiguration('plainwire.requestsFolder')) {
        watcher?.dispose();
        watcher = setupWatcher();
        tree.refresh();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      watcher?.dispose();
      watcher = setupWatcher();
      tree.refresh();
    }),
  );

  void offerLegacyMigration(ctx, () => {
    watcher?.dispose();
    watcher = setupWatcher();
    tree.refresh();
  });

  const targetDir = (node?: Node): string | undefined => {
    if (node?.type === 'folder') return node.dir;
    if (node?.type === 'request') return path.dirname(node.file);
    const sel = view.selection[0];
    if (sel?.type === 'folder') return sel.dir;
    if (sel?.type === 'request') return path.dirname(sel.file);
    return paths()?.apiDir;
  };

  const reg = (id: string, fn: (...args: never[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg('plainwire.refresh', () => tree.refresh());

  // MCP (free): refresh the stable shim on every activation so client configs survive updates.
  const mcpShim = () => writeShim(path.join(ctx.globalStorageUri.fsPath, 'mcp'), process.execPath, ctx.asAbsolutePath(path.join('dist', 'mcp.js')));
  try { if (fs.existsSync(path.join(ctx.globalStorageUri.fsPath, 'mcp', shimName()))) mcpShim(); } catch { /* refreshed on next setup */ }
  reg('plainwire.setupMcp', async () => {
    const p = requirePaths();
    if (!p) return;
    const picks = await vscode.window.showQuickPick([
      { label: 'Claude Code', description: CLIENT_FILES['claude-code'], client: 'claude-code' as McpClient, picked: true },
      { label: 'Cursor', description: CLIENT_FILES.cursor, client: 'cursor' as McpClient },
      { label: 'VS Code (Copilot agent mode)', description: CLIENT_FILES.vscode, client: 'vscode' as McpClient },
    ], { canPickMany: true, title: 'Set up the Plainwire MCP server for...' });
    if (!picks || !picks.length) return;
    try {
      const shim = mcpShim();
      const written = picks.map((x) => path.relative(p.root, writeClientConfig(x.client, p.root, shim)));
      const allow = path.join(p.root, '.plainwire', 'mcp.json');
      if (!fs.existsSync(allow)) { fs.mkdirSync(path.dirname(allow), { recursive: true }); fs.writeFileSync(allow, JSON.stringify({ allowedHosts: [] }, null, 2) + '\n'); written.push(path.relative(p.root, allow)); }
      void vscode.window.showInformationMessage(`Plainwire MCP set up: ${written.join(', ')}. Tools: list/run requests and collections, import, and WebSocket / SSE / Socket.IO / gRPC streams (open_stream, stream_send, stream_read, stream_close). Agents can contact loopback hosts only, plus origins you add to .plainwire/mcp.json "allowedHosts". Secrets are masked in every tool result. Restart the client to pick it up.`);
    } catch (e) {
      void vscode.window.showErrorMessage('MCP setup failed: ' + (e instanceof Error ? e.message : String(e)));
    }
  });

  reg('plainwire.newRequest', async (node?: Node, presetProtocol?: unknown) => {
    if (!requirePaths()) return;
    const dir = targetDir(node)!;
    type Kind = 'http' | 'graphql' | 'websocket' | 'sse' | 'socketio' | 'grpc';
    const kinds: (vscode.QuickPickItem & { proto: Kind })[] = [
      { label: '$(globe) HTTP', description: 'REST and other HTTP requests', proto: 'http' },
      { label: '$(symbol-structure) GraphQL', description: 'Query with schema autocomplete', proto: 'graphql' },
      { label: '$(plug) WebSocket', description: 'Two-way messages', proto: 'websocket' },
      { label: '$(radio-tower) SSE', description: 'Server-Sent Events stream', proto: 'sse' },
      { label: '$(comment-discussion) Socket.IO', description: 'Events over Socket.IO', proto: 'socketio' },
      { label: '$(server-process) gRPC', description: 'Unary and server streaming', proto: 'grpc' },
    ];
    let kind = kinds.find((k) => k.proto === presetProtocol)?.proto;
    if (!kind) {
      const pick = await vscode.window.showQuickPick(kinds, { title: 'New Request (1/2): type', placeHolder: 'HTTP, GraphQL, WebSocket, SSE, Socket.IO or gRPC' });
      if (!pick) return;
      kind = pick.proto;
    }
    const input = await vscode.window.showInputBox({
      title: `New ${kinds.find((k) => k.proto === kind)!.label.replace(/^\$\([^)]+\)\s*/, '')} request (2/2): name`,
      prompt: 'Request name. Shortcut: a prefix sets the method or type, e.g. "POST Create user", "WS Chat", "SSE Feed".',
      placeHolder: 'Get users',
    });
    if (!input) return;
    const parsed = parseNewRequestName(input);
    const name = parsed.name;
    // A typed prefix wins over the picked type.
    if (parsed.proto) kind = parsed.proto;
    let req: ApiRequest;
    if (kind === 'websocket' || kind === 'sse' || kind === 'socketio') req = newStreamRequest(name, kind, '');
    else if (kind === 'grpc') req = { ...newRequest(name, 'GET', ''), protocol: 'grpc', grpc: { service: '', method: '' }, body: { type: 'json', content: '{}' } };
    else if (kind === 'graphql') req = { ...newRequest(name, parsed.method ?? 'POST', ''), body: { type: 'graphql', content: '', variables: '' } };
    else req = newRequest(name, parsed.method ?? 'GET', '');
    const file = createRequestFile(dir, name, req);
    tree.refresh();
    RequestPanel.open(ctx, env, file);
  });

  reg('plainwire.newFolder', async (node?: Node) => {
    if (!requirePaths()) return;
    const parent = targetDir(node)!;
    const name = await vscode.window.showInputBox({ prompt: 'Collection / folder name', placeHolder: 'users' });
    if (!name) return;
    createFolder(parent, name.trim());
    tree.refresh();
  });

  reg('plainwire.openRequest', (node?: RequestNode) => {
    if (node?.type === 'request') RequestPanel.open(ctx, env, node.file);
  });

  reg('plainwire.sendRequest', (node?: Node) => {
    if (node?.type === 'request') {
      RequestPanel.open(ctx, env, node.file).requestSend();
      return;
    }
    const p = RequestPanel.active();
    if (p) p.requestSend();
    else void vscode.window.showInformationMessage('Open a request first (click one in the Plainwire view).');
  });

  reg('plainwire.renameItem', async (node?: Node) => {
    const n = node ?? view.selection[0];
    if (!n) return;
    const name = await vscode.window.showInputBox({ prompt: 'New name', value: n.name });
    if (!name || name === n.name) return;
    try {
      if (n.type === 'request') {
        const target = renameRequestFile(n.file, name.trim());
        RequestPanel.onFileRenamed(n.file, target);
      } else {
        renameFolder(n.dir, name.trim());
      }
    } catch (e) {
      void vscode.window.showErrorMessage(`Rename failed: ${(e as Error).message}`);
    }
    tree.refresh();
  });

  reg('plainwire.deleteItem', async (node?: Node) => {
    const n = node ?? view.selection[0];
    if (!n) return;
    const what = n.type === 'folder' ? `folder "${n.name}" and all requests in it` : `request "${n.name}"`;
    const ok = await vscode.window.showWarningMessage(`Delete ${what}? Files are moved to the trash when possible.`, { modal: true }, 'Delete');
    if (ok !== 'Delete') return;
    const uri = vscode.Uri.file(n.type === 'folder' ? n.dir : n.file);
    try {
      await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: true });
    } catch {
      await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
    }
    if (n.type === 'request') RequestPanel.onFileDeleted(n.file);
    tree.refresh();
  });

  // ---------- Environments view ----------
  const envTree = new EnvTree(env);
  const envTreeView = vscode.window.createTreeView('plainwire.environments', { treeDataProvider: envTree });
  ctx.subscriptions.push(envTreeView);

  // Activity: sends across requests, newest first; filter; click re-opens the request.
  const activity = new ActivityLog(ctx, () => paths()?.root);
  setActivityLog(activity);
  const activityView = vscode.window.createTreeView('plainwire.activity', { treeDataProvider: activity });
  ctx.subscriptions.push(activityView, { dispose: () => setActivityLog(undefined) });
  reg('plainwire.activity.open', async (e?: ActivityEntry) => {
    if (!e) return;
    const abs = activity.absolute(e);
    if (abs && fs.existsSync(abs)) RequestPanel.open(ctx, env, abs);
    else void vscode.window.showWarningMessage(`Plainwire: ${e.file} no longer exists (renamed or deleted). The activity entry was ${e.method} ${e.url}.`);
  });
  reg('plainwire.activity.filter', async () => {
    const q = await vscode.window.showInputBox({ title: 'Filter activity', value: activity.query, prompt: 'Words match name, URL, file or method. Also status:5xx, status:404, method:post, env:staging, error' });
    if (q === undefined) return;
    activity.setQuery(q);
    activityView.description = activity.query ? `filter: ${activity.query}` : undefined;
  });
  reg('plainwire.activity.clearFilter', () => { activity.setQuery(''); activityView.description = undefined; });
  reg('plainwire.activity.clear', async () => {
    const ok = await vscode.window.showWarningMessage('Clear the activity list for this workspace?', { modal: true }, 'Clear');
    if (ok === 'Clear') await activity.clear();
  });
  reg('plainwire.env.create', () => createEnvironment(env));
  reg('plainwire.env.activate', (n?: EnvNode) => (n?.kind === 'env' ? env.setActive(n.name) : env.pick()));
  reg('plainwire.env.rename', (n?: EnvNode) => renameEnvironment(env, n ?? envTreeView.selection.find((x) => x.kind === 'env')));
  reg('plainwire.env.delete', (n: EnvNode) => deleteEnvironment(env, n));
  reg('plainwire.addVariable', (name?: unknown) => addVariable(env, { name: typeof name === 'string' ? name : undefined }));
  reg('plainwire.env.addVariable', (n?: EnvNode) => addVariable(env, { envName: n?.kind === 'env' ? n.name : undefined }));
  reg('plainwire.env.editVariable', (n: EnvNode) => editVariable(env, n));
  reg('plainwire.env.moveVariable', (n: EnvNode) => moveVariable(env, n));
  reg('plainwire.env.deleteVariable', (n: EnvNode) => deleteVariable(env, n));

  reg('plainwire.switchEnvironment', () => env.pick());
  reg('plainwire.openEnvironments', () => env.openFile());

  // ---------- Importers ----------
  const runImport = async (results: ImportResult[]) => {
    const p = requirePaths();
    if (!p) return;
    const nonEmpty = results.filter((r) => r.collections.length || r.environments.length);
    const skipped = results.flatMap((r) => r.skipped);
    if (!nonEmpty.length) {
      out.appendLine(`[import] nothing to import:\n  ${skipped.join('\n  ')}`);
      out.show(true);
      void vscode.window.showWarningMessage(`Nothing to import. ${skipped[0] ?? ''}`);
      return;
    }
    const reqs = nonEmpty.reduce((n, r) => n + r.collections.reduce((m, c) => m + countRequests(c), 0), 0);
    // Skip reasons of sources that produced nothing (non-empty sources carry theirs in their report).
    const skippedSources = results.filter((r) => !nonEmpty.includes(r)).flatMap((r) => r.skipped);
    // Relative servers ("/api/v1", typical for swaggo): ask for the origin instead of leaving a broken baseUrl.
    for (const at of relativeBaseUrls(nonEmpty)) {
      const envName = nonEmpty[at.result].environments[at.env].name;
      const origin = await vscode.window.showInputBox({
        title: `Base URL for "${envName}"`,
        prompt: `The API description's server is relative (${at.url || 'empty'}). Enter the server it runs on; ${at.url || 'nothing'} is appended. Esc keeps it as-is (edit it later in the Environments view).`,
        value: 'http://localhost:8080',
        validateInput: (v) => (/^https?:\/\/[^/\s]+/i.test(v.trim()) ? undefined : 'Enter an http:// or https:// URL, for example http://localhost:8080'),
      });
      if (origin) applyBaseUrl(nonEmpty, at, origin);
    }
    const { ImportReportPanel } = await import('./ui/importReport');
    // Preview first: a dry run computes every path, rename and .env key without writing.
    let plan: { source: string; report: ReturnType<typeof writeImport> }[];
    try {
      const reports = planImports(nonEmpty, p.root, p.apiDir);
      plan = nonEmpty.map((r, i) => ({ source: r.source, report: reports[i] }));
    } catch (e) {
      void vscode.window.showErrorMessage(`Import not possible: ${(e as Error).message}`);
      return;
    }
    const again = reimportWarning(plan.flatMap((x) => x.report.renamed ?? []));
    if (again && (await vscode.window.showWarningMessage('Already imported?', { modal: true, detail: again }, 'Import as a copy')) !== 'Import as a copy') {
      void vscode.window.setStatusBarMessage('Plainwire: import cancelled, nothing was written.', 4000);
      return;
    }
    if (!(await ImportReportPanel.preview(ctx, { root: p.root, entries: plan, skippedSources }))) {
      void vscode.window.setStatusBarMessage('Plainwire: import cancelled, nothing was written.', 4000);
      return;
    }
    const entries: { source: string; report: ReturnType<typeof writeImport> }[] = [];
    try {
      for (const r of nonEmpty) {
        const report = writeImport(r, p.root, p.apiDir);
        entries.push({ source: r.source, report });
        out.appendLine(`[import] ${new Date().toISOString()} from ${r.source}`);
        out.appendLine(formatReport(report));
        out.appendLine('');
      }
    } catch (e) {
      void vscode.window.showErrorMessage(`Import stopped: ${(e as Error).message}`);
      if (!entries.length) return;
    }
    const planned = plan.flatMap((x) => x.report.files ?? []).join('\n');
    const actual = entries.flatMap((x) => x.report.files ?? []).join('\n');
    const notice = planned !== actual ? 'The workspace changed between the preview and the import, so some paths differ from the preview. The list below is what was actually written; nothing was overwritten.' : undefined;
    if (skipped.length) out.appendLine(`[import] skipped sources:\n  ${skipped.join('\n  ')}`);
    out.show(true);
    tree.refresh();
    env.notifyChanged();
    ImportReportPanel.show(ctx, { root: p.root, entries, skippedSources, notice });
    void vscode.window.showInformationMessage(`Imported ${reqs} request(s). See the "Plainwire" output for details and anything skipped.`);
  };

  const pickFiles = async (title: string, folders = false, exts = ['json']) =>
    vscode.window.showOpenDialog({
      title,
      canSelectMany: !folders,
      canSelectFiles: !folders,
      canSelectFolders: folders,
      filters: folders ? undefined : { [exts.join(', ').toUpperCase()]: exts },
    });

  reg('plainwire.importThunder', async () => {
    const ws = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const tcConfig = vscode.workspace.getConfiguration('thunder-client');
    const extra: string[] = [];
    const custom = tcConfig.get<string>('customLocation');
    if (custom) extra.push(custom.replace(/^\$HOME|^~/, os.homedir()), path.join(custom.replace(/^\$HOME|^~/, os.homedir()), 'thunder-tests'));
    const found = [
      ...new Set([...thunderCandidateDirs(os.homedir(), process.platform, process.env.APPDATA, ws), ...extra.filter((d) => fs.existsSync(d))]),
    ];
    type Item = vscode.QuickPickItem & { dir?: string; action?: 'file' | 'folder' };
    const items: Item[] = found.map((d) => ({ label: `$(database) ${path.basename(path.dirname(path.dirname(d))) || d}`, description: d, dir: d }));
    items.push({ label: '$(file) Choose exported Thunder Client JSON file(s)...', action: 'file' });
    items.push({ label: '$(folder) Choose a Thunder Client data folder...', action: 'folder', detail: 'e.g. thunder-tests/ or the extension globalStorage folder' });
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Import from Thunder Client',
      placeHolder: found.length ? 'Local Thunder Client data found. Pick a source:' : 'No local Thunder Client data found automatically. Choose a file or folder:',
    });
    if (!pick) return;
    if (pick.dir) {
      await runImport([importPath(pick.dir)]);
      return;
    }
    const uris = await pickFiles(pick.action === 'folder' ? 'Thunder Client data folder' : 'Thunder Client export file(s)', pick.action === 'folder');
    if (uris?.length) await runImport(uris.map((u) => importPath(u.fsPath)));
  });

  reg('plainwire.importPostman', async () => {
    const uris = await pickFiles('Postman collection (v2.1) or environment JSON');
    if (uris?.length) await runImport(uris.map((u) => importPath(u.fsPath)));
  });

  reg('plainwire.capturedVariables', async () => {
    const m = env.capturedMap();
    const names = Object.keys(m).sort();
    type Item = vscode.QuickPickItem & { clear?: boolean };
    const items: Item[] = names.map((n) => {
      const shown = sessionRedactor.redact(m[n]);
      return { label: `{{${n}}}`, description: shown.length > 60 ? shown.slice(0, 60) + '...' : shown };
    });
    if (names.length) items.push({ label: '$(trash) Clear all captured variables', clear: true });
    const pick = await vscode.window.showQuickPick(items, {
      title: `Captured variables (${env.active ?? 'No Environment'}) - memory only, cleared when VS Code closes`,
      placeHolder: names.length ? 'Captured values override environment and .env values with the same name' : 'Nothing captured yet. Add captures in a request\'s Tests tab.',
    });
    if (pick?.clear) {
      const n = env.clearCaptured();
      void vscode.window.showInformationMessage(`Plainwire: cleared ${n} captured variable(s).`);
    }
  });

  reg('plainwire.importOpenApi', async () => {
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: true,
      openLabel: 'Import',
      title: 'OpenAPI 3.0 / 3.1 description (JSON or YAML)',
      filters: { 'OpenAPI (JSON, YAML)': ['json', 'yaml', 'yml'], 'All files': ['*'] },
    });
    if (uris?.length) await runImport(await Promise.all(uris.map((u) => importPathAsync(u.fsPath))));
  });

  // Re-import an OpenAPI file into an existing collection without clobbering edits (docs/OPENAPI_SYNC.md).
  reg('plainwire.syncOpenApi', async (node?: Node) => {
    const p = requirePaths();
    if (!p) return;
    let dir = node?.type === 'folder' ? node.dir : undefined;
    if (!dir) {
      let subs: string[] = [];
      try {
        subs = fs.readdirSync(p.apiDir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
      } catch {
        /* none */
      }
      if (!subs.length) {
        void vscode.window.showWarningMessage('Plainwire: no collections yet. Import the OpenAPI file first.');
        return;
      }
      const pick = await vscode.window.showQuickPick(subs, { title: 'Collection to sync (imported from OpenAPI)' });
      if (!pick) return;
      dir = path.join(p.apiDir, pick);
    }
    if (!isInside(p.apiDir, dir)) {
      void vscode.window.showErrorMessage('Plainwire: target folder is outside the requests folder.');
      return;
    }
    const uris = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Sync', title: 'Updated OpenAPI 3.0 / 3.1 description', filters: { 'OpenAPI (JSON, YAML)': ['json', 'yaml', 'yml'], 'All files': ['*'] } });
    if (!uris?.length) return;
    try {
      const result = await importPathAsync(uris[0].fsPath);
      if (!result.collections.length) {
        void vscode.window.showErrorMessage(`Plainwire: no OpenAPI operations found in ${path.basename(uris[0].fsPath)}. ${result.skipped.join(' ')}`);
        return;
      }
      const plan = syncOpenApi(result, dir, p.root);
      out.appendLine(formatSyncPlan(plan, false));
      out.show(true);
      const n = (a: string) => plan.items.filter((i) => i.action === a).length;
      if (!n('update') && !n('add')) {
        void vscode.window.showInformationMessage(`Plainwire: nothing to update. ${n('conflict')} conflict(s), ${plan.removed.length} operation(s) no longer in the spec (see the Plainwire output).`);
        return;
      }
      const ok = await vscode.window.showInformationMessage(
        `Sync ${path.basename(dir)} with ${path.basename(uris[0].fsPath)}?`,
        { modal: true, detail: `${n('update')} file(s) updated, ${n('add')} added. ${n('conflict')} conflict(s) keep your version. ${plan.removed.length} operation(s) no longer in the spec are kept. No file is deleted. Details are in the Plainwire output.` },
        'Apply Sync',
      );
      if (ok !== 'Apply Sync') return;
      const done = syncOpenApi(result, dir, p.root, { apply: true });
      out.appendLine(formatSyncPlan(done, true));
      tree.refresh();
      void vscode.window.showInformationMessage(`Plainwire: synced ${path.basename(dir)}: ${done.items.filter((i) => i.action === 'update').length} updated, ${done.items.filter((i) => i.action === 'add').length} added.`);
    } catch (e) {
      void vscode.window.showErrorMessage(`Plainwire: sync failed: ${(e as Error).message}`);
    }
  });

  reg('plainwire.import', async () => {
    const pick = await vscode.window.showQuickPick(
      [
        { label: 'Thunder Client', description: 'local data or exported JSON', id: 'thunder' },
        { label: 'Postman', description: 'collection v2.1 / environment JSON', id: 'postman' },
        { label: 'OpenAPI', description: '3.0 / 3.1 JSON or YAML', id: 'openapi' },
        { label: 'Insomnia', description: 'export v4 JSON or v5 YAML', id: 'any' },
        { label: 'HAR', description: 'browser DevTools / proxy capture (.har)', id: 'any' },
        { label: 'Bruno', description: 'collection folder (with bruno.json)', id: 'bruno' },
        { label: 'Any supported file(s)...', description: 'auto-detect format', id: 'any' },
      ],
      { title: 'Import requests' },
    );
    if (!pick) return;
    if (pick.id === 'thunder') {
      await vscode.commands.executeCommand('plainwire.importThunder');
      return;
    }
    if (pick.id === 'postman') {
      await vscode.commands.executeCommand('plainwire.importPostman');
      return;
    }
    if (pick.id === 'openapi') {
      await vscode.commands.executeCommand('plainwire.importOpenApi');
      return;
    }
    if (pick.id === 'bruno') {
      const dirs = await pickFiles('Bruno collection folder (contains bruno.json)', true);
      if (dirs?.length) await runImport([importPath(dirs[0].fsPath)]);
      return;
    }
    const uris = await pickFiles('Files to import', false, ['json', 'yaml', 'yml', 'har']);
    if (uris?.length) await runImport(await Promise.all(uris.map((u) => importPathAsync(u.fsPath))));
  });

  // ---------- cURL ----------
  // Parsing is pure string processing: nothing from the input is executed or read from disk.
  reg('plainwire.importCurl', async (node?: Node) => {
    const p = requirePaths();
    if (!p) return;
    const dir = targetDir(node)!;
    if (!isInside(p.apiDir, dir)) {
      void vscode.window.showErrorMessage('Plainwire: target folder is outside the requests folder.');
      return;
    }
    const clip = (await vscode.env.clipboard.readText()).trim();
    const clipIsCurl = /^(\$\s*)?\S*curl(\.exe)?\s/i.test(clip);
    let text: string | undefined = clipIsCurl ? clip : undefined;
    if (clipIsCurl) {
      const pick = await vscode.window.showQuickPick(
        [
          { label: '$(clippy) Use cURL command from clipboard', description: clip.length > 80 ? clip.slice(0, 77) + '...' : clip, id: 'clip' },
          { label: '$(edit) Paste / type a command...', id: 'type' },
        ],
        { title: 'Import from cURL' },
      );
      if (!pick) return;
      if (pick.id === 'type') text = undefined;
    }
    if (text === undefined) {
      text = await vscode.window.showInputBox({ title: 'Import from cURL', prompt: 'Paste a curl command. It is parsed only, never executed.', placeHolder: "curl -X POST https://api.example.com/users -H 'Content-Type: application/json' -d '{}'" });
      if (!text) return;
    }
    let parsed;
    try {
      parsed = parseCurl(text);
    } catch (e) {
      const msg = e instanceof CurlParseError ? e.message : (e as Error).message;
      void vscode.window.showErrorMessage(`Plainwire: could not parse curl command: ${msg}`);
      return;
    }
    const name = await vscode.window.showInputBox({ title: 'Import from cURL', prompt: 'Request name', value: parsed.request.name || 'Imported request' });
    if (!name?.trim()) return;
    const req = parsed.request;
    req.name = name.trim();
    try {
      // Secrets go to <workspace>/.env as {{VARS}}, same as the collection importers.
      const dotenvPath = path.join(p.root, '.env');
      let existing: string[] = [];
      try {
        existing = Object.keys(parseDotenv(fs.readFileSync(dotenvPath, 'utf8')));
      } catch {
        /* no .env yet */
      }
      const secrets = scrubCurlSecrets(req, existing);
      assertSafeTarget(p.root, path.join(dir, 'request.json'));
      if (Object.keys(secrets).length) {
        assertSafeTarget(p.root, dotenvPath);
        appendDotenv(dotenvPath, secrets, `Secrets extracted from a curl command imported as "${req.name}".\nKeep this file out of git.`, p.root);
        parsed.warnings.push(`${Object.keys(secrets).length} secret value(s) moved to .env: ${Object.keys(secrets).join(', ')}`);
      }
      const file = createRequestFile(dir, req.name, req);
      tree.refresh();
      if (parsed.warnings.length) {
        out.appendLine(`[curl] ${new Date().toISOString()} imported "${req.name}" -> ${path.relative(p.root, file)}`);
        parsed.warnings.forEach((w) => out.appendLine(`  - ${w}`));
        out.show(true);
      }
      RequestPanel.open(ctx, env, file);
    } catch (e) {
      void vscode.window.showErrorMessage(`Plainwire: import failed: ${(e as Error).message}`);
    }
  });

  const pickRequestFile = async (node: Node | undefined, title: string): Promise<string | undefined> => {
    const n = node ?? view.selection[0];
    if (n?.type === 'request') return n.file;
    const root = tree.rootNode();
    const all = root ? flattenRequests(root) : [];
    if (!all.length) {
      void vscode.window.showInformationMessage('Plainwire: no requests to copy.');
      return undefined;
    }
    const base = paths()?.apiDir ?? '';
    const pick = await vscode.window.showQuickPick(
      all.map((r) => ({ label: r.name, description: path.relative(base, r.file), file: r.file })),
      { title },
    );
    return pick?.file;
  };

  /** Copy a snippet. {{variables}} stay unresolved; the session redactor masks any known secret as a backstop. */
  const copySnippet = async (file: string, lang: SnippetLang): Promise<void> => {
    const label = SNIPPET_LANGS.find((l) => l.id === lang)!.label;
    try {
      const text = sessionRedactor.redact(toSnippet(resolveInherited(readRequest(file), file, env.apiDir), lang));
      await vscode.env.clipboard.writeText(text);
      const open = await vscode.window.showInformationMessage(`Plainwire: copied as ${label} ({{variables}} left unresolved, secrets never filled in).`, 'Open in Editor');
      if (open) {
        const language = { curl: 'shellscript', fetch: 'javascript', python: 'python', go: 'go' }[lang];
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: text, language }), { viewColumn: vscode.ViewColumn.Beside });
      }
    } catch (e) {
      void vscode.window.showErrorMessage(`Plainwire: could not copy as ${label}: ${(e as Error).message}`);
    }
  };

  reg('plainwire.copyAsCurl', async (node?: Node) => {
    const file = await pickRequestFile(node, 'Copy request as cURL');
    if (file) await copySnippet(file, 'curl');
  });

  reg('plainwire.copyAsSnippet', async (node?: Node, lang?: unknown) => {
    const file = await pickRequestFile(node, 'Copy request as code snippet');
    if (!file) return;
    let id = SNIPPET_LANGS.find((l) => l.id === lang)?.id;
    if (!id) {
      const pick = await vscode.window.showQuickPick(SNIPPET_LANGS.map((l) => ({ label: l.label, description: l.detail, id: l.id })), { title: 'Copy as code snippet ({{variables}} stay unresolved)' });
      id = pick?.id;
    }
    if (id) await copySnippet(file, id);
  });

  reg('plainwire.manageTrustedHosts', async () => {
    const hosts = getTrustedHosts(ctx);
    type Item = vscode.QuickPickItem & { origin?: string; clearAll?: boolean };
    const items: Item[] = [
      ...hosts.map((h) => ({ label: h, origin: h, description: 'trusted in this workspace' })),
      { label: 'Built-in (always trusted, any port)', kind: vscode.QuickPickItemKind.Separator },
      ...BUILTIN_TRUSTED_HOSTNAMES.map((h) => ({ label: h, description: 'built-in, cannot be removed' })),
    ];
    if (hosts.length) items.push({ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: '$(trash) Clear all trusted hosts', clearAll: true });
    const picked = await vscode.window.showQuickPick(items, {
      canPickMany: true,
      title: hosts.length ? 'Select trusted hosts to remove' : 'No hosts trusted in this workspace yet',
    });
    if (!picked?.length) return;
    const remove = picked.some((p) => p.clearAll) ? hosts : picked.flatMap((p) => (p.origin ? [p.origin] : []));
    if (!remove.length) return;
    await setTrustedHosts(ctx, hosts.filter((h) => !remove.includes(h)));
    void vscode.window.showInformationMessage(`Plainwire: removed ${remove.length} trusted host(s).`);
  });

  // OAuth2 tokens live in memory only (per VS Code session). Secret values are never shown here.
  reg('plainwire.clearOAuth2Tokens', async () => {
    const n = sessionTokenCache.clear();
    const r = await refreshTokenStore(ctx.secrets).clear();
    void vscode.window.showInformationMessage(`Plainwire: cleared ${n} cached OAuth2 token(s) and ${r} stored refresh token(s).`);
  });

  // ---------- Runner ----------
  // ---------- License (docs/LICENSING.md) ----------
  // Offline only: the key lives in SecretStorage and is verified locally with Ed25519.
  // Missing, invalid or expired keys mean the free plan; nothing free is ever gated.
  const LICENSE_SECRET = 'plainwire.licenseKey';
  let license: LicenseState = { status: 'none', plan: 'free' };
  const loadLicense = async () => {
    try {
      license = verifyLicense(await ctx.secrets.get(LICENSE_SECRET));
    } catch {
      license = { status: 'none', plan: 'free' }; // secret storage unavailable: free, never a crash
    }
    void vscode.commands.executeCommand('setContext', 'plainwire.pro', license.status === 'valid');
    return license;
  };
  void loadLicense();
  reg('plainwire.enterLicense', async () => {
    const key = await vscode.window.showInputBox({ title: 'Plainwire Pro license key', prompt: 'Paste the key from your purchase email. It is checked on this machine only and stored in VS Code secret storage.', password: true, ignoreFocusOut: true });
    if (!key?.trim()) return;
    const st = verifyLicense(key);
    if (st.status === 'invalid') {
      void vscode.window.showErrorMessage(`Plainwire: ${describeLicense(st)} The key was not saved.`);
      return;
    }
    await ctx.secrets.store(LICENSE_SECRET, key.replace(/\s+/g, ''));
    await loadLicense();
    void vscode.window.showInformationMessage(`Plainwire: ${describeLicense(license)}`);
  });
  reg('plainwire.removeLicense', async () => {
    await ctx.secrets.delete(LICENSE_SECRET);
    await loadLicense();
    void vscode.window.showInformationMessage('Plainwire: license key removed. Free plan.');
  });
  reg('plainwire.licenseStatus', async () => {
    // Enter / Remove are offered here so they are reachable from the Requests view ... menu, not only the palette.
    const pick = await vscode.window.showInformationMessage(`Plainwire: ${describeLicense(await loadLicense())}`, 'Enter License Key...', 'Remove License Key');
    if (pick === 'Enter License Key...') await vscode.commands.executeCommand('plainwire.enterLicense');
    else if (pick === 'Remove License Key') await vscode.commands.executeCommand('plainwire.removeLicense');
  });

  // ---------- Mock server ----------
  let mock: { server: MockServer; label: string } | undefined;
  const mockLog = vscode.window.createOutputChannel('Plainwire Mock');
  const mockItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  mockItem.command = 'plainwire.stopMockServer';
  ctx.subscriptions.push(mockLog, mockItem, { dispose: () => void mock?.server.close() });
  const stopMock = async () => {
    if (!mock) return false;
    await mock.server.close();
    mockLog.appendLine(`Stopped ${mock.label}.`);
    mock = undefined;
    mockItem.hide();
    return true;
  };
  reg('plainwire.stopMockServer', async () => {
    if (!(await stopMock())) void vscode.window.showInformationMessage('Plainwire: no mock server is running.');
  });
  reg('plainwire.startMockServer', async () => {
    const kind = await vscode.window.showQuickPick([
      { label: 'Request files', id: 'requests', detail: 'Serve each request\'s Mock response (Settings tab) at its URL path' },
      { label: 'OpenAPI file...', id: 'openapi', detail: 'Serve response examples, or samples generated from schemas' },
    ], { title: 'Mock server source' });
    if (!kind) return;
    let built: { routes: MockRoute[]; warnings: string[] };
    let label: string;
    if (kind.id === 'requests') {
      const root = tree.rootNode();
      if (!root) { void vscode.window.showInformationMessage('Plainwire: no requests folder in this workspace.'); return; }
      const all: { label: string; f: FolderNode }[] = [{ label: '(all requests)', f: root }];
      const walk = (f: FolderNode, prefix: string) => f.folders.forEach((c) => { all.push({ label: prefix + c.name, f: c }); walk(c, prefix + c.name + '/'); });
      walk(root, '');
      const pick = all.length > 1 ? await vscode.window.showQuickPick(all, { title: 'Mock which folder?' }) : all[0];
      if (!pick) return;
      const items: { label: string; request: ApiRequest }[] = [];
      for (const n of flattenRequests(pick.f)) {
        try { items.push({ label: path.relative(pick.f.dir, n.file).replace(/\.json$/, '').split(path.sep).join('/'), request: readRequest(n.file) }); } catch { /* unreadable files are shown in the tree */ }
      }
      built = routesFromRequests(items);
      label = `requests in ${pick.label}`;
    } else {
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { OpenAPI: ['json', 'yaml', 'yml'] }, defaultUri: env.root ? vscode.Uri.file(env.root) : undefined, openLabel: 'Mock this API' });
      if (!picked?.[0]) return;
      try {
        const { spec, warnings } = await loadOpenApiSpec(Buffer.from(await vscode.workspace.fs.readFile(picked[0])).toString('utf8'));
        built = routesFromOpenApi(spec);
        built.warnings.unshift(...warnings);
      } catch (e) {
        void vscode.window.showErrorMessage(`Plainwire: ${(e as Error).message}`);
        return;
      }
      label = path.basename(picked[0].fsPath);
    }
    if (!built.routes.length) { void vscode.window.showWarningMessage('Plainwire: nothing to mock (no HTTP requests or operations found).'); return; }
    const portIn = await vscode.window.showInputBox({ prompt: 'Port on 127.0.0.1 (0 = any free port)', value: '4010', validateInput: (v) => (/^\d+$/.test(v.trim()) && +v <= 65535 ? undefined : 'A port number from 0 to 65535') });
    if (portIn === undefined) return;
    await stopMock();
    try {
      const server = await startMockServer(built.routes, { port: parseInt(portIn, 10), log: (l) => mockLog.appendLine(l) });
      mock = { server, label };
    } catch (e) {
      void vscode.window.showErrorMessage(`Plainwire: mock server could not start: ${(e as Error).message}`);
      return;
    }
    mockLog.appendLine(`Mock server for ${label} on ${mock.server.url} (127.0.0.1 only). ${built.routes.length} route(s):`);
    for (const r of built.routes) mockLog.appendLine(`  ${r.method.padEnd(7)} ${r.pattern}  <- ${r.source}  [${r.responses.map((x) => x.status).join(', ')}]`);
    for (const w of built.warnings) mockLog.appendLine(`  note: ${w}`);
    mockLog.show(true);
    mockItem.text = `$(server-process) Mock :${mock.server.port}`;
    mockItem.tooltip = `Plainwire mock server (${label}) on ${mock.server.url}. Click to stop.`;
    mockItem.show();
    const c = await vscode.window.showInformationMessage(`Plainwire: mock server on ${mock.server.url} (${built.routes.length} routes).`, 'Copy URL', 'Stop');
    if (c === 'Copy URL') await vscode.env.clipboard.writeText(mock?.server.url ?? '');
    if (c === 'Stop') await stopMock();
  });

  let lastRun: { summary: IterationSummary; title: string; env?: string } | undefined;
  const exportReport = async () => {
    if (!lastRun) {
      void vscode.window.showInformationMessage('Plainwire: run a collection first.');
      return;
    }
    const base = env.root ? vscode.Uri.file(path.join(env.root, `plainwire-report-${lastRun.title.replace(/[^A-Za-z0-9_-]+/g, '-')}.html`)) : undefined;
    const target = await vscode.window.showSaveDialog({ defaultUri: base, filters: { HTML: ['html'] }, saveLabel: 'Save report' });
    if (!target) return;
    const html = htmlReport(lastRun.summary, { title: lastRun.title, environment: lastRun.env, generatedAt: new Date().toLocaleString(), tool: 'Plainwire for VS Code' });
    await vscode.workspace.fs.writeFile(target, Buffer.from(html, 'utf8'));
    void vscode.window.showInformationMessage(`Plainwire: report saved to ${target.fsPath}`);
  };
  reg('plainwire.exportRunReport', exportReport);
  reg('plainwire.loadTest', async (node?: Node) => {
    const p = requirePaths();
    if (!p) return;
    let target: Node | undefined = node ?? view.selection[0];
    if (!target) {
      const root = tree.rootNode();
      if (!root) return;
      const picks: (vscode.QuickPickItem & { n: Node })[] = [{ label: '$(folder) (all requests)', n: root }];
      const walk = (f: FolderNode, prefix: string) => {
        for (const c of f.folders) {
          picks.push({ label: `$(folder) ${prefix}${c.name}`, n: c });
          walk(c, prefix + c.name + '/');
        }
        for (const r of f.requests) picks.push({ label: `$(file) ${prefix}${r.name}`, description: r.method, n: r });
      };
      walk(root, '');
      const pick = await vscode.window.showQuickPick(picks, { title: 'Load test which request or collection?' });
      if (!pick) return;
      target = pick.n;
    }
    const nodes = target.type === 'folder' ? flattenRequests(target) : [target];
    if (!nodes.length) {
      void vscode.window.showInformationMessage('No requests in this folder.');
      return;
    }
    const base = target.type === 'folder' ? target.dir : path.dirname(target.file);
    const items: RunItem[] = nodes.map((n) => {
      const label = path.relative(base, n.file).replace(/\.json$/, '').split(path.sep).join('/');
      try {
        return { file: n.file, label, request: resolveInherited(readRequest(n.file), n.file, env.apiDir) };
      } catch (e) {
        return { file: n.file, label, loadError: (e as Error).message };
      }
    });
    const { LoadPanel, loadTitle } = await import('./ui/loadPanel');
    // Nodes posted from the request editor carry only { type, file }: fall back to the request's name.
    new LoadPanel(ctx, env, loadTitle((target as { name?: unknown }).name, items, target.type === 'folder' ? target.dir : target.file), items);
  });

  reg('plainwire.runFolder', (node?: Node) => runFolder(node, false));
  reg('plainwire.runFolderWithData', (node?: Node) => runFolder(node, true));

  /** Ask for data file / iterations / parallel. undefined = cancelled. */
  async function askIterations(): Promise<{ rows?: VarMap[]; dataFile?: string; iterations?: number; parallel: number } | undefined> {
    const mode = await vscode.window.showQuickPick([
      { label: 'Use a data file (CSV or JSON)...', id: 'data', detail: 'One iteration per row; columns become {{variables}}' },
      { label: 'Repeat the collection N times', id: 'repeat', detail: 'No data file' },
    ], { title: 'Run collection with data or iterations' });
    if (!mode) return undefined;
    let rows: VarMap[] | undefined;
    let dataFile: string | undefined;
    if (mode.id === 'data') {
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'Data files': ['csv', 'json'] }, defaultUri: env.root ? vscode.Uri.file(env.root) : undefined, openLabel: 'Use data file' });
      if (!picked?.[0]) return undefined;
      const kind = dataKind(picked[0].fsPath);
      if (!kind) { void vscode.window.showErrorMessage('Plainwire: the data file must be .csv or .json.'); return undefined; }
      try {
        const st = await vscode.workspace.fs.stat(picked[0]);
        if (st.size > MAX_DATA_BYTES) throw new DataFileError('Data file is larger than 10 MB.');
        rows = parseDataFile(Buffer.from(await vscode.workspace.fs.readFile(picked[0])).toString('utf8'), kind);
        if (!rows.length) throw new DataFileError('The data file has no rows.');
      } catch (e) {
        void vscode.window.showErrorMessage(`Plainwire: ${(e as Error).message}`);
        return undefined;
      }
      dataFile = path.basename(picked[0].fsPath);
    }
    const intIn = async (prompt: string, value: string, max: number) => {
      const v = await vscode.window.showInputBox({ prompt, value, validateInput: (x) => (/^\d+$/.test(x.trim()) && +x >= 1 && +x <= max ? undefined : `A whole number from 1 to ${max}`) });
      return v === undefined ? undefined : parseInt(v, 10);
    };
    const iterations = await intIn(rows ? `Iterations (the file has ${rows.length} row${rows.length === 1 ? '' : 's'}; more iterations reuse rows in order)` : 'How many times?', String(rows?.length ?? 2), MAX_ITERATIONS);
    if (iterations === undefined) return undefined;
    const parallel = iterations > 1 ? await intIn('Iterations running at the same time (1 = one after another). Parallel iterations use their own in-memory cookies.', '1', MAX_PARALLEL) : 1;
    if (parallel === undefined) return undefined;
    return { rows, dataFile, iterations, parallel };
  }

  async function chooseFolder(node: Node | undefined, title: string): Promise<FolderNode | undefined> {
    if (node?.type === 'folder') return node;
    const root = tree.rootNode();
    if (!root) return undefined;
    const all: { label: string; f: FolderNode }[] = [{ label: '(all requests)', f: root }];
    const walk = (f: FolderNode, prefix: string) => f.folders.forEach((c) => {
      all.push({ label: prefix + c.name, f: c });
      walk(c, prefix + c.name + '/');
    });
    walk(root, '');
    const pick = await vscode.window.showQuickPick(all.map((a) => ({ label: a.label, f: a.f })), { title });
    return pick?.f;
  }

  reg('plainwire.editFolderSettings', async (node?: Node) => {
    const p = requirePaths();
    if (!p) return;
    const folder = await chooseFolder(node, 'Edit settings of which folder?');
    if (!folder) return;
    const f = path.join(folder.dir, FOLDER_FILE);
    if (!fs.existsSync(f)) {
      fs.writeFileSync(f, JSON.stringify({ kind: 'folder', version: 1, headers: [], auth: { type: 'none' } }, null, 2) + '\n');
    }
    await vscode.window.showTextDocument(vscode.Uri.file(f));
    void vscode.window.showInformationMessage('Plainwire: headers here are added to every request in this folder. Requests whose Auth is "Inherit" use this auth. Use {{VAR}} from .env for secrets.');
  });

  reg('plainwire.exportCollection', async (node?: Node) => {
    const p = requirePaths();
    if (!p) return;
    const folder = await chooseFolder(node, 'Export which collection?');
    if (!folder) return;
    const fmt = await vscode.window.showQuickPick([
      { label: 'Postman Collection v2.1', id: 'postman', ext: 'postman_collection.json' },
      { label: 'OpenAPI 3.0 (JSON)', id: 'openapi', ext: 'openapi.json' },
      { label: 'OpenAPI 3.0 (YAML)', id: 'openapi-yaml', ext: 'openapi.yaml' },
      { label: '.http file (REST Client / JetBrains)', id: 'http', ext: 'http' },
    ], { title: `Export ${folder.name} as...` });
    if (!fmt) return;
    const tree2 = loadExportTree(folder, env.apiDir);
    let res: { text: string; warnings: string[]; count: number };
    if (fmt.id === 'postman') res = exportPostman(tree2.folder);
    else if (fmt.id === 'http') res = exportHttpFile(tree2.folder);
    else {
      // Servers like {{baseUrl}}: use the active environment's non-secret value when there is one.
      const vars: Record<string, string> = {};
      const active = env.active;
      const envs = env.readEnvFile().file.environments;
      if (active && envs[active]) for (const [k, v] of Object.entries(envs[active])) if (!looksSecret(k)) vars[k] = v;
      const o = exportOpenApi(tree2.folder, vars);
      res = fmt.id === 'openapi-yaml' ? { ...o, text: dumpYaml(o.doc, { noRefs: true, lineWidth: -1 }) } : o;
    }
    res.warnings.unshift(...tree2.errors);
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(p.root, `${folder.name}.${fmt.ext}`)), saveLabel: 'Export' });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(res.text, 'utf8'));
    out.appendLine(`Exported ${res.count} request(s) from ${folder.name} to ${target.fsPath} (${fmt.label}).`);
    for (const w of res.warnings) out.appendLine('  - ' + w);
    if (res.warnings.length) out.show(true);
    void vscode.window.showInformationMessage(`Plainwire: exported ${res.count} request(s)${res.warnings.length ? `, ${res.warnings.length} note(s) in the Plainwire output` : ''}. Request files hold {{placeholders}}; .env values are never exported.`);
  });

  async function runFolder(node: Node | undefined, withOptions: boolean): Promise<void> {
    const p = requirePaths();
    if (!p) return;
    const folder = await chooseFolder(node, 'Run which collection?');
    if (!folder) return;
    const nodes = flattenRequests(folder);
    if (!nodes.length) {
      void vscode.window.showInformationMessage('No requests in this folder.');
      return;
    }
    const items: RunItem[] = nodes.map((n) => {
      const label = path.relative(folder!.dir, n.file).replace(/\.json$/, '').split(path.sep).join('/');
      try {
        return { file: n.file, label, request: resolveInherited(readRequest(n.file), n.file, env.apiDir) };
      } catch (e) {
        return { file: n.file, label, loadError: (e as Error).message };
      }
    });
    const iter = withOptions ? await askIterations() : { parallel: 1 };
    if (!iter) return;
    const baseMaps = env.varMaps();
    // Host confirmation uses the first data row; later rows are re-checked before each send.
    const maps = iter.rows ? [baseMaps[0], iter.rows[0], ...baseMaps.slice(1)] : baseMaps;
    const sendable = items.flatMap((it) => (it.request && !isStreaming(it.request) ? [{ name: it.label, request: it.request }] : []));
    // Pre-run requests are confirmed up front too (and re-checked before each send).
    const preLoad = env.apiDir ? preRunLoader(env.apiDir) : undefined;
    if (preLoad) for (const it of items) for (const st of it.request?.preRun?.steps ?? []) { try { sendable.push({ name: st.request, request: preLoad(st.request) }); } catch { /* reported when it runs */ } }
    // Origins confirmed for this run ("Allow once" included). Captured values can
    // change a later request's host mid-run, so every request is re-checked before sending.
    const allowed = new Set(collectUntrusted(sendable, maps, getTrustedHosts(ctx)).map((u) => u.origin));
    if (!(await confirmHosts(ctx, sendable, maps))) {
      void vscode.window.showInformationMessage('Plainwire: run cancelled, nothing was sent.');
      return;
    }
    const readFile = await uploadReader(env.root, sendable, maps);
    if (!readFile) {
      void vscode.window.showInformationMessage('Plainwire: run cancelled, nothing was sent.');
      return;
    }
    const iterations = iter.iterations ?? 1;
    const panel = new RunnerPanel(ctx, folder.name, items.length * iterations, env.active);
    let cancelled = false;
    panel.onDispose(() => (cancelled = true));
    const timeoutMs = vscode.workspace.getConfiguration('plainwire').get<number>('timeoutMs', 30000);
    const cj = await jarFor(env.active);
    // Host prompts are serialized (parallel iterations can reach beforeSend together).
    let gate: Promise<unknown> = Promise.resolve();
    const summary = await runIterations(items, baseMaps.slice(1), sendRequest, {
      rows: iter.rows,
      iterations,
      parallel: iter.parallel,
      dataFile: iter.dataFile,
      sharedCaptured: baseMaps[0],
      timeoutMs,
      cookieJar: cj?.jar,
      onCookiesChanged: cj?.changed,
      isCancelled: () => cancelled,
      onResult: (r) => {
        panel.add(iterations > 1 ? { ...r, label: `#${r.iteration} ${r.label}` } : r);
        if (!r.skipped) void getActivityLog()?.add({ at: new Date().toISOString(), file: r.file, name: r.label, method: r.method, url: r.url, status: r.status, timeMs: r.timeMs, error: !r.passed, env: env.active ?? null, source: 'runner' });
      },
      tokenCache: sessionTokenCache,
      redactor: sessionRedactor,
      readFile,
      authCode: authCodeOptions(ctx),
      preRun: preLoad ? { load: preLoad } : undefined,
      beforeSend: (request, current) => {
        const run = gate.then(() => recheck(request, current));
        gate = run.catch(() => undefined);
        return run;
      },
    });
    async function recheck(request: ApiRequest, current: VarMap[]): Promise<string | undefined> {
        if (!vscode.workspace.getConfiguration('plainwire').get<boolean>('confirmNewHosts', true)) return undefined;
        const item = [{ name: request.name, request }];
        const fresh = collectUntrusted(item, current, [...getTrustedHosts(ctx), ...allowed]);
        if (!fresh.length) return undefined;
        if (!(await confirmHosts(ctx, item, current))) return `Not sent: ${fresh.map((u) => u.origin).join(', ')} was not confirmed (the host came from a captured variable).`;
        for (const u of fresh) allowed.add(u.origin);
        return undefined;
    }
    if (Object.keys(baseMaps[0]).length) env.notifyChanged();
    panel.finish(summary);
    lastRun = { summary, title: folder.name, env: env.active };
    const verdict = `Plainwire: ${summary.passed} passed, ${summary.failed} failed${summary.skipped ? `, ${summary.skipped} skipped` : ''}${iterations > 1 ? ` over ${iterations} iterations` : ''}.`;
    void vscode.window.showInformationMessage(verdict, 'Export HTML Report').then((c) => { if (c) void exportReport(); });
    }
}

export function deactivate(): void {
  RequestPanel.disposeAll();
  sessionTokenCache.clear();
  sessionRedactor.clear();
}
