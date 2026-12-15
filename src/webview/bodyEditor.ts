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
import { autocompletion, closeBrackets } from '@codemirror/autocomplete';
import { linter, Diagnostic } from '@codemirror/lint';
import { completion as gqlCompletion, graphqlLanguageSupport, stateExtensions as gqlState, updateSchema as gqlUpdateSchema, getSchema as gqlGetSchema } from 'cm6-graphql';
import * as gqlSchema from './gqlSchema';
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
  '.cm-tooltip': { backgroundColor: 'var(--vscode-editorSuggestWidget-background, var(--vscode-editorWidget-background))', color: 'var(--vscode-editorSuggestWidget-foreground, var(--vscode-editor-foreground))', border: '1px solid var(--vscode-editorSuggestWidget-border, var(--vscode-widget-border, transparent))' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--vscode-editorSuggestWidget-selectedBackground, var(--vscode-list-activeSelectionBackground))', color: 'var(--vscode-editorSuggestWidget-selectedForeground, var(--vscode-list-activeSelectionForeground))' },
  '.cm-completionDetail': { color: 'var(--vscode-descriptionForeground)', fontStyle: 'normal', marginLeft: '8px' },
  '.cm-diagnostic-error': { borderLeft: '3px solid var(--vscode-editorError-foreground)' },
  '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy var(--vscode-editorError-foreground)' },
});

const varMatcher = new MatchDecorator({ regexp: /\{\{\s*[A-Za-z0-9_.$-]+\s*\}\}/g, decoration: Decoration.mark({ class: 'cm-pw-var' }) });
const varPlugin = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = varMatcher.createDeco(view); }
  update(u: ViewUpdate) { this.decorations = varMatcher.updateDeco(u, this.decorations); }
}, { decorations: (v) => v.decorations });

// Schema validation that tolerates {{vars}} (masked before parsing), instead of cm6-graphql's lint.
const gqlLint = linter((view) => {
  const schema = gqlGetSchema(view.state);
  if (!schema) return [];
  const doc = view.state.doc;
  return gqlSchema.validateQuery(schema, doc.toString()).map((p): Diagnostic => {
    let from = 0;
    if (p.line && p.line <= doc.lines) from = Math.min(doc.line(p.line).from + Math.max(0, (p.column ?? 1) - 1), doc.length);
    const to = Math.min(doc.length, from + Math.max(1, /^\w+/.exec(doc.sliceString(from, from + 64))?.[0].length ?? 1));
    return { from, to, severity: 'error', message: p.message };
  });
}, { delay: 400 });

function langExt(lang: string, schema?: gqlSchema.GraphQLSchema): Extension {
  if (lang === 'json') return json();
  if (lang === 'xml') return xml();
  if (lang === 'graphql') return [graphqlLanguageSupport(), gqlState(schema), gqlCompletion, autocompletion({ activateOnTyping: true }), closeBrackets(), gqlLint];
  return [];
}

export interface CreateOptions {
  doc: string;
  mode: string; // body mode or 'json' for GraphQL variables
  label: string;
  onChange: (text: string) => void;
  /** GraphQL query editor: schema for autocomplete and validation. */
  schema?: gqlSchema.GraphQLSchema;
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
    langExt(opts.mode === 'graphql' ? 'graphql' : languageFor(opts.mode), opts.schema),
    EditorView.updateListener.of((u) => { if (u.docChanged) opts.onChange(u.state.doc.toString()); }),
  ];
  return new EditorView({ parent, state: EditorState.create({ doc: opts.doc, extensions }) });
}

export function setText(view: EditorView, text: string): void {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}

/** Set or clear the schema of a GraphQL query editor. */
export function setSchema(view: EditorView, schema?: gqlSchema.GraphQLSchema): void {
  gqlUpdateSchema(view, schema);
}

/** Insert text at the cursor (replacing the selection) and focus. */
export function insertAtCursor(view: EditorView, text: string): void {
  const r = view.state.selection.main;
  view.dispatch({ changes: { from: r.from, to: r.to, insert: text }, selection: { anchor: r.from + text.length } });
  view.focus();
}

export function getText(view: EditorView): string {
  return view.state.doc.toString();
}

export { gqlSchema };
export { contentTypeFor, formatJson, formatXml, languageFor, maskVars, validateJson, validateXml };
