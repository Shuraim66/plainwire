import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

const common = { bundle: true, sourcemap: !production, minify: production, logLevel: 'info' };
const contexts = await Promise.all([
  esbuild.context({
    ...common,
    entryPoints: ['src/extension.ts'],
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    outfile: 'dist/extension.js',
    // ws optionally requires these native add-ons inside try/catch; never bundled.
    external: ['vscode', 'bufferutil', 'utf-8-validate'],
  }),
  // MCP stdio server (started by the shim, see src/mcp/setup.ts).
  esbuild.context({
    ...common,
    entryPoints: ['src/mcp/server.ts'],
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    outfile: 'dist/mcp.js',
    external: ['vscode', 'bufferutil', 'utf-8-validate'],
  }),
  // Webview body editor (Monaco core), fully bundled: no CDN, no network.
  // Also emits dist/bodyEditor.css (codicon font inlined as a data: URL).
  esbuild.context({
    ...common,
    entryPoints: ['src/webview/bodyEditor.ts'],
    format: 'iife',
    globalName: 'PlainwireBodyEditor',
    platform: 'browser',
    target: 'chrome108',
    outfile: 'dist/bodyEditor.js',
    loader: { '.ttf': 'dataurl' },
    // Always minify the webview bundle; it ships in the VSIX.
    minify: true,
    sourcemap: false,
  }),
  // Monaco's editor web worker (started from a blob: URL in the webview).
  esbuild.context({
    ...common,
    entryPoints: ['node_modules/monaco-editor/esm/vs/editor/editor.worker.js'],
    format: 'iife',
    platform: 'browser',
    target: 'chrome108',
    outfile: 'dist/editorWorker.js',
    minify: true,
    sourcemap: false,
  }),
]);
if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
} else {
  await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
}
