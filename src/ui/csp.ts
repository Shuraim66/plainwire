// Content Security Policy of the request editor webview (pure, unit-tested).
/**
 * CSP of the request editor webview. Scripts: nonce only. Styles: extension
 * files plus nonce'd <style> elements (Monaco adds those at runtime; the bundle
 * stamps them with the page nonce). Inline style="" attributes are allowed
 * (style-src-attr): Monaco's line renderer writes them; they cannot run
 * script. Monaco's editor worker is started from a
 * blob: URL made from the fetched dist/editorWorker.js. Fonts: the codicon
 * font is inlined in bodyEditor.css as a data: URL.
 */
export function editorCsp(cspSource: string, nonce: string): string {
  return `default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${cspSource} data:; font-src data:; connect-src ${cspSource}; worker-src blob:;`;
}

/** CSP of the load test panel: nonce scripts, extension styles only (the chart is a canvas). */
export function loadCsp(cspSource: string, n: string): string {
  return `default-src 'none'; style-src ${cspSource}; script-src 'nonce-${n}'; img-src ${cspSource} data:;`;
}
