// Webview-side code editor for request bodies (CodeMirror 6), bundled by
// esbuild into dist/bodyEditor.js as an IIFE. No network access, no CDN, no
// innerHTML. Styles are injected by CodeMirror through constructable
// stylesheets, which the webview CSP (style-src cspSource) does not block.
import { EditorState, Extension } from '@codemirror/state';
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection,
  Decoration, MatchDecorator, ViewPlugin, ViewUpdate, DecorationSet,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxHighlighting, HighlightStyle, bracketMatching, indentOnInput } from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { xml } from '@codemirror/lang-xml';
import { tags as t } from '@lezer/highlight';
import { contentTypeFor, formatJson, formatXml, languageFor, maskVars, validateJson, validateXml } from '../model/bodyFormat';

const highlight = HighlightStyle.define([
  { tag: [t.propertyName, t.attributeName], color: 'var(--vscode-symbolIcon-propertyForeground, var(--vscode-debugTokenExpression-name, #9cdcfe))' },
  { tag: [t.string, t.attributeValue], color: 'var(--vscode-debugTokenExpression-string, #ce9178)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--vscode-debugTokenExpression-number, #b5cea8)' },
  { tag: [t.tagName, t.angleBracket], color: 'var(--vscode-symbolIcon-classForeground, #4ec9b0)' },
  { tag: [t.comment], color: 'var(--vscode-descriptionForeground)', fontStyle: 'italic' },
  { tag: [t.keyword], color: 'var(--vscode-symbolIcon-keywordForeground, #569cd6)' },
]);

const theme = EditorView.theme({
  '&': { color: 'var(--vscode-editor-foreground)', backgroundColor: 'var(--vscode-input-background)', border: '1px solid var(--vscode-input-border, transparent)', fontSize: 'var(--vscode-editor-font-size)', minHeight: '160px' },
  '&.cm-focused': { outline: '1px solid var(--vscode-focusBorder)' },
  '.cm-scroller': { fontFamily: 'var(--vscode-editor-font-family)', lineHeight: '1.5' },
  '.cm-content': { caretColor: 'var(--vscode-editorCursor-foreground)' },
  '.cm-gutters': { backgroundColor: 'var(--vscode-editorGutter-background, transparent)', color: 'var(--vscode-editorLineNumber-foreground)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'var(--vscode-editor-lineHighlightBackground, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--vscode-editorLineNumber-activeForeground)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--vscode-editor-selectionBackground)' },
  '.cm-pw-var': { color: 'var(--vscode-textLink-foreground)', fontWeight: '600' },
  '.cm-pw-err': { textDecoration: 'underline wavy var(--vscode-editorError-foreground)' },
});

const varMatcher = new MatchDecorator({ regexp: /\{\{\s*[A-Za-z0-9_.$-]+\s*\}\}/g, decoration: Decoration.mark({ class: 'cm-pw-var' }) });
const varPlugin = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = varMatcher.createDeco(view); }
  update(u: ViewUpdate) { this.decorations = varMatcher.updateDeco(u, this.decorations); }
}, { decorations: (v) => v.decorations });

function langExt(lang: string): Extension {
  if (lang === 'json') return json();
  if (lang === 'xml') return xml();
  return [];
}

export interface CreateOptions {
  doc: string;
  mode: string; // body mode or 'json' for GraphQL variables
  label: string;
  onChange: (text: string) => void;
}

export function create(parent: HTMLElement, opts: CreateOptions): EditorView {
  // Keep the file's own line separator so edits do not rewrite CRLF bodies.
  const sep = opts.doc.includes('\r\n') ? '\r\n' : '\n';
  const extensions: Extension[] = [
    lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(), drawSelection(), history(),
    indentOnInput(), bracketMatching(), syntaxHighlighting(highlight), theme, varPlugin,
    EditorState.lineSeparator.of(sep),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': opts.label, spellcheck: 'false' }),
    keymap.of([
      // Swallow Mod-Enter (default keymap would insert a blank line); the
      // event still bubbles to the webview's global Ctrl+Enter = Send handler.
      { key: 'Mod-Enter', run: () => true },
      indentWithTab, ...defaultKeymap, ...historyKeymap,
    ]),
    langExt(languageFor(opts.mode)),
    EditorView.updateListener.of((u) => { if (u.docChanged) opts.onChange(u.state.doc.toString()); }),
  ];
  return new EditorView({ parent, state: EditorState.create({ doc: opts.doc, extensions }) });
}

export function setText(view: EditorView, text: string): void {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}

export { contentTypeFor, formatJson, formatXml, languageFor, maskVars, validateJson, validateXml };
