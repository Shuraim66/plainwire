// Webview-side code editor for request bodies (Monaco), bundled by esbuild into
// dist/bodyEditor.js (IIFE) + dist/bodyEditor.css. No network access, no CDN.
//
// Only the editor core is bundled (monaco-editor/esm/vs/editor/edcore.main),
// plus the Monarch tokenizers for XML and GraphQL from basic-languages and a
// small JSON tokenizer below. The bundled JSON/CSS/TS language services (and
// their web workers) are NOT included: diagnostics come from Plainwire's own
// validators (src/model/bodyFormat.ts) as Monaco markers, so the red squiggle
// and the status line under the editor always come from the same parse.
import * as monaco from './monacoLite';
import { conf as xmlConf, language as xmlLang } from './xmlLang';
import { conf as gqlConf, language as gqlLang } from 'monaco-editor/esm/vs/basic-languages/graphql/graphql.js';
import { conf as jsConf, language as jsLang } from 'monaco-editor/esm/vs/basic-languages/javascript/javascript.js';
import { getAutocompleteSuggestions, Position as GqlPosition } from 'graphql-language-service';
import * as gqlSchema from './gqlSchema';
import * as gqlBuilder from './gqlBuilder';
import * as clipboard from './clipboard';
import { contentTypeFor, formatJson, formatXml, languageFor, maskVars, validateJson, validateXml, BodyProblem } from '../model/bodyFormat';

type Editor = monaco.editor.IStandaloneCodeEditor;

// ---------- CSP: Monaco adds <style> elements at runtime ----------
// The webview CSP only allows styles from the extension and nonce'd inline
// styles; give Monaco's dynamic <style> elements the page nonce.
const pageNonce = (document.currentScript as HTMLScriptElement | null)?.nonce || '';
if (pageNonce) {
  const orig = Document.prototype.createElement;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (Document.prototype as any).createElement = function (this: Document, tag: string, o?: ElementCreationOptions) {
    const el = orig.call(this, tag, o);
    if (String(tag).toLowerCase() === 'style') (el as HTMLStyleElement).nonce = pageNonce;
    return el;
  };
}

// ---------- Web worker ----------
// The editor core uses one worker (word suggestions, links, unicode checks).
// The webview cannot start a worker from an extension resource URL, so the
// bundled dist/editorWorker.js is fetched and started from a blob: URL
// (CSP: worker-src blob:, connect-src cspSource). If that fails, Monaco runs
// the same code on the main thread.
const workerUrl = (document.currentScript as HTMLScriptElement | null)?.dataset.worker;
let workerBlobUrl: Promise<string> | undefined;
(globalThis as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(): Promise<Worker> {
    if (!workerUrl) return Promise.reject(new Error('no worker url'));
    workerBlobUrl ??= fetch(workerUrl).then((r) => r.text()).then((t) => URL.createObjectURL(new Blob([t], { type: 'text/javascript' })));
    return workerBlobUrl.then((u) => new Worker(u));
  },
};

// ---------- Languages ----------
monaco.languages.register({ id: 'xml' });
monaco.languages.setMonarchTokensProvider('xml', xmlLang);
monaco.languages.setLanguageConfiguration('xml', xmlConf);
// Pre/post-request scripts: syntax colouring only (no TS language service / worker).
monaco.languages.register({ id: 'javascript' });
monaco.languages.setMonarchTokensProvider('javascript', jsLang);
monaco.languages.setLanguageConfiguration('javascript', jsConf);
monaco.languages.register({ id: 'graphql' });
monaco.languages.setMonarchTokensProvider('graphql', gqlLang);
monaco.languages.setLanguageConfiguration('graphql', gqlConf);

monaco.languages.register({ id: 'json' });
monaco.languages.setLanguageConfiguration('json', {
  brackets: [['{', '}'], ['[', ']']],
  autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '"', close: '"', notIn: ['string'] }],
  surroundingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '"', close: '"' }],
});
monaco.languages.setMonarchTokensProvider('json', {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'type'], // property names
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/"(?:[^"\\]|\\.)*$/, 'string.invalid'],
      [/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/\{\{\s*[A-Za-z0-9_.$-]+\s*\}\}/, 'variable'],
      [/[{}[\]]/, '@brackets'],
      [/[,:]/, 'delimiter'],
    ],
  },
});

// GraphQL autocomplete from the fetched schema (graphql-language-service).
const schemas = new Map<string, gqlSchema.GraphQLSchema>();
const kindMap: Record<number, monaco.languages.CompletionItemKind> = {
  2: monaco.languages.CompletionItemKind.Method, 3: monaco.languages.CompletionItemKind.Function,
  5: monaco.languages.CompletionItemKind.Field, 6: monaco.languages.CompletionItemKind.Variable,
  7: monaco.languages.CompletionItemKind.Class, 8: monaco.languages.CompletionItemKind.Interface,
  10: monaco.languages.CompletionItemKind.Property, 13: monaco.languages.CompletionItemKind.Enum,
  14: monaco.languages.CompletionItemKind.Keyword, 20: monaco.languages.CompletionItemKind.EnumMember,
};
monaco.languages.registerCompletionItemProvider('graphql', {
  triggerCharacters: ['{', '(', ':', '$', '@', ' ', '\n'],
  provideCompletionItems(model, position) {
    const schema = schemas.get(model.uri.toString());
    if (!schema) return { suggestions: [] };
    const word = model.getWordUntilPosition(position);
    const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
    const items = getAutocompleteSuggestions(schema, model.getValue(), new GqlPosition(position.lineNumber - 1, position.column - 1));
    return {
      suggestions: items.map((it) => ({
        label: it.label,
        kind: (it.kind !== undefined && kindMap[it.kind]) || monaco.languages.CompletionItemKind.Text,
        detail: it.detail ?? undefined,
        documentation: it.documentation ?? undefined,
        insertText: it.label,
        range,
      })),
    };
  },
});

// ---------- Theme: follows the VS Code theme (body class) ----------
function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.body).getPropertyValue(name).trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : fallback;
}
function applyTheme(): void {
  const cls = document.body.classList;
  const hc = cls.contains('vscode-high-contrast');
  const dark = cls.contains('vscode-dark') || (hc && !cls.contains('vscode-high-contrast-light'));
  const base: monaco.editor.BuiltinTheme = hc ? (dark ? 'hc-black' : 'hc-light') : dark ? 'vs-dark' : 'vs';
  monaco.editor.defineTheme('plainwire', {
    base, inherit: true,
    rules: [{ token: 'variable', foreground: cssVar('--vscode-textLink-foreground', dark ? '#3794ff' : '#006ab1').slice(1), fontStyle: 'bold' }],
    colors: {
      'editor.background': cssVar('--vscode-input-background', cssVar('--vscode-editor-background', dark ? '#1e1e1e' : '#ffffff')),
      'editor.foreground': cssVar('--vscode-editor-foreground', dark ? '#d4d4d4' : '#000000'),
    },
  });
  monaco.editor.setTheme('plainwire');
}
let themeWatch: MutationObserver | undefined;
function ensureTheme(): void {
  if (themeWatch) return;
  applyTheme();
  themeWatch = new MutationObserver(applyTheme);
  themeWatch.observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

// ---------- Editor ----------
export interface CreateOptions {
  doc: string;
  mode: string; // body mode ('json' | 'xml' | 'text'), 'graphql', 'javascript' (scripts); 'json' for GraphQL variables
  label: string;
  onChange: (text: string) => void;
  /** Ctrl/Cmd+Enter inside the editor (Send). */
  onSubmit?: () => void;
  /** GraphQL query editor: schema for autocomplete and validation. */
  schema?: gqlSchema.GraphQLSchema;
}

export interface BodyView {
  editor: Editor;
  mode: string;
  destroy(): void;
}

const VAR_RE = /\{\{\s*[A-Za-z0-9_.$-]+\s*\}\}/g;

/** Problems for a mode, as shown in the status line and as editor markers. */
export function problemsFor(mode: string, text: string, schema?: gqlSchema.GraphQLSchema): BodyProblem[] {
  if (mode === 'json') { const p = validateJson(text); return p ? [p] : []; }
  if (mode === 'xml') { const p = validateXml(text); return p ? [p] : []; }
  if (mode === 'graphql' && schema) return gqlSchema.validateQuery(schema, text).map((p) => ({ message: p.message, offset: 0, line: p.line ?? 1, column: p.column ?? 1 }));
  return [];
}

function refresh(view: BodyView, schema?: gqlSchema.GraphQLSchema): void {
  const model = view.editor.getModel();
  if (!model) return;
  const text = model.getValue();
  const markers = problemsFor(view.mode, text, schema).map((p) => {
    const line = Math.min(Math.max(1, p.line), model.getLineCount());
    const col = Math.min(Math.max(1, p.column), model.getLineMaxColumn(line));
    const word = model.getWordAtPosition({ lineNumber: line, column: col });
    const end = word && word.startColumn <= col ? word.endColumn : Math.min(col + 1, model.getLineMaxColumn(line));
    return { severity: monaco.MarkerSeverity.Error, message: p.message, startLineNumber: line, startColumn: col, endLineNumber: line, endColumn: Math.max(end, col + 1) };
  });
  monaco.editor.setModelMarkers(model, 'plainwire', markers);
}

let seq = 0;
export function create(parent: HTMLElement, opts: CreateOptions): BodyView {
  ensureTheme();
  const lang = opts.mode === 'graphql' || opts.mode === 'javascript' ? opts.mode : languageFor(opts.mode) === 'text' ? 'plaintext' : languageFor(opts.mode);
  const uri = monaco.Uri.parse(`inmemory://plainwire/${++seq}.${lang}`);
  const model = monaco.editor.createModel(opts.doc, lang, uri);
  const fontFamily = getComputedStyle(document.body).getPropertyValue('--vscode-editor-font-family').trim() || undefined;
  const fontSize = parseInt(getComputedStyle(document.body).getPropertyValue('--vscode-editor-font-size'), 10) || 13;
  const editor = monaco.editor.create(parent, {
    model, theme: 'plainwire', ariaLabel: opts.label,
    minimap: { enabled: false }, lineNumbers: 'on', scrollBeyondLastLine: false, wordWrap: 'on',
    fontFamily, fontSize, tabSize: 2, renderLineHighlight: 'line', fixedOverflowWidgets: true,
    automaticLayout: true, scrollbar: { alwaysConsumeMouseWheel: false },
    wordBasedSuggestions: 'off', quickSuggestions: lang === 'graphql', links: false, contextmenu: true,
    glyphMargin: false, folding: true, overviewRulerLanes: 0,
  });
  const view: BodyView = {
    editor, mode: lang === 'plaintext' ? 'text' : lang,
    destroy() { schemas.delete(uri.toString()); editor.dispose(); model.dispose(); },
  };
  if (opts.schema) schemas.set(uri.toString(), opts.schema);

  // Grow with the content, between 160 px and 60% of the viewport.
  const fit = () => {
    const h = Math.max(160, Math.min(editor.getContentHeight() + 2, Math.round(window.innerHeight * 0.6)));
    if (parent.style.height !== h + 'px') parent.style.height = h + 'px';
  };
  editor.onDidContentSizeChange(fit);
  fit();

  // {{variable}} highlighting as decorations (the language tokenizer is untouched).
  const vars = editor.createDecorationsCollection();
  const paintVars = () => {
    const out: monaco.editor.IModelDeltaDecoration[] = [];
    for (const m of model.findMatches(VAR_RE.source, false, true, false, null, false, 1000)) out.push({ range: m.range, options: { inlineClassName: 'pw-var' } });
    vars.set(out);
  };
  paintVars();
  refresh(view, opts.schema);

  model.onDidChangeContent(() => {
    paintVars();
    refresh(view, schemas.get(uri.toString()));
    opts.onChange(model.getValue());
  });

  editor.addAction({
    id: 'plainwire.format', label: 'Format Body', contextMenuGroupId: '1_modification',
    keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
    precondition: undefined,
    run: () => { format(view); },
  });
  // Ctrl/Cmd+Enter sends (instead of Monaco's "insert line after").
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => opts.onSubmit?.());
  clipboard.attach(editor, parent);
  return view;
}

/** Pretty-print JSON or XML in place (undoable). Throws when the text cannot be formatted. */
export function format(view: BodyView): void {
  const model = view.editor.getModel();
  if (!model) return;
  const text = model.getValue();
  let out: string;
  if (view.mode === 'json') out = formatJson(text);
  else if (view.mode === 'xml') out = formatXml(text);
  else return;
  if (out === text) return;
  view.editor.pushUndoStop();
  view.editor.executeEdits('plainwire.format', [{ range: model.getFullModelRange(), text: out }]);
  view.editor.pushUndoStop();
}

export function setText(view: BodyView, text: string): void {
  view.editor.getModel()?.setValue(text);
}

/** Set or clear the schema of a GraphQL query editor. */
export function setSchema(view: BodyView, schema?: gqlSchema.GraphQLSchema): void {
  const model = view.editor.getModel();
  if (!model) return;
  if (schema) schemas.set(model.uri.toString(), schema); else schemas.delete(model.uri.toString());
  refresh(view, schema);
}

/** Insert text at the cursor (replacing the selection) and focus. */
export function insertAtCursor(view: BodyView, text: string): void {
  const sel = view.editor.getSelection();
  if (!sel) return;
  view.editor.executeEdits('plainwire.insert', [{ range: sel, text, forceMoveMarkers: true }]);
  view.editor.focus();
}

export function getText(view: BodyView): string {
  return view.editor.getModel()?.getValue() ?? '';
}

// ---------- Read-only response viewer ----------
export interface ViewerOptions {
  text: string;
  /** 'json' | 'xml' | 'html' | 'text' */
  lang: string;
  label: string;
  wrap: boolean;
  /** Restore folds/scroll from an earlier viewer of the same text. */
  viewState?: unknown;
}

export interface ResponseViewer {
  editor: Editor;
  foldAll(): void;
  unfoldAll(): void;
  find(): void;
  setWrap(on: boolean): void;
  viewState(): unknown;
  destroy(): void;
}

/** Response body viewer: read-only Monaco with folding (gutter arrows), find and wrap. */
export function createViewer(parent: HTMLElement, opts: ViewerOptions): ResponseViewer {
  ensureTheme();
  const lang = opts.lang === 'json' || opts.lang === 'xml' ? opts.lang : opts.lang === 'html' ? 'xml' : 'plaintext';
  const model = monaco.editor.createModel(opts.text, lang, monaco.Uri.parse(`inmemory://plainwire/resp-${++seq}.${lang}`));
  const fontFamily = getComputedStyle(document.body).getPropertyValue('--vscode-editor-font-family').trim() || undefined;
  const fontSize = parseInt(getComputedStyle(document.body).getPropertyValue('--vscode-editor-font-size'), 10) || 13;
  const editor = monaco.editor.create(parent, {
    model, theme: 'plainwire', ariaLabel: opts.label, readOnly: true, domReadOnly: true,
    minimap: { enabled: false }, lineNumbers: 'on', scrollBeyondLastLine: false, wordWrap: opts.wrap ? 'on' : 'off',
    fontFamily, fontSize, renderLineHighlight: 'none', fixedOverflowWidgets: true, automaticLayout: true,
    scrollbar: { alwaysConsumeMouseWheel: false }, links: false, contextmenu: true,
    glyphMargin: false, folding: true, showFoldingControls: 'always', foldingStrategy: 'indentation',
    foldingMaximumRegions: 20000, overviewRulerLanes: 0, occurrencesHighlight: 'off', selectionHighlight: false,
  });
  if (opts.viewState) { try { editor.restoreViewState(opts.viewState as monaco.editor.ICodeEditorViewState); } catch { /* stale */ } }
  const fit = () => {
    const h = Math.max(120, Math.min(editor.getContentHeight() + 2, Math.round(window.innerHeight * 0.75)));
    if (parent.style.height !== h + 'px') parent.style.height = h + 'px';
  };
  editor.onDidContentSizeChange(fit);
  fit();
  clipboard.attach(editor, parent);
  const run = (id: string) => { editor.focus(); void editor.getAction(id)?.run(); };
  return {
    editor,
    foldAll: () => run('editor.foldAll'),
    unfoldAll: () => run('editor.unfoldAll'),
    find: () => run('actions.find'),
    setWrap: (on) => editor.updateOptions({ wordWrap: on ? 'on' : 'off' }),
    viewState: () => editor.saveViewState(),
    destroy() { editor.dispose(); model.dispose(); },
  };
}

export { gqlSchema, gqlBuilder };
export const setClipboardBridge = clipboard.setClipboardBridge;
export { contentTypeFor, formatJson, formatXml, languageFor, maskVars, validateJson, validateXml };
