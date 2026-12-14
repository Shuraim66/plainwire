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
  // Webview body editor (CodeMirror 6), fully bundled: no CDN, no runtime fetch.
  esbuild.context({
    ...common,
    entryPoints: ['src/webview/bodyEditor.ts'],
    format: 'iife',
    globalName: 'PlainwireBodyEditor',
    platform: 'browser',
    target: 'chrome108',
    outfile: 'dist/bodyEditor.js',
    // Always minify the webview bundle; it ships in the VSIX.
    minify: true,
  }),
]);
if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
} else {
  await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
}
