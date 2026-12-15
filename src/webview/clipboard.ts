// Clipboard for Monaco inside a VS Code webview.
//
// In a webview iframe the browser clipboard is unreliable: navigator.clipboard
// needs a permission the iframe does not have, and document.execCommand('paste')
// is refused, so Monaco's own Paste action (keyboard and context menu) does
// nothing. Here Cut / Copy / Paste go through the extension host
// (vscode.env.clipboard) over postMessage. A native clipboard event that
// still reaches the editor for the same gesture is deduplicated, so one
// gesture never pastes or cuts twice; when no host round-trip happened, the
// native event is left to Monaco (fallback).
import * as monaco from './monacoLite';

type Editor = monaco.editor.IStandaloneCodeEditor;

export interface ClipboardBridge {
  read(): Promise<string>;
  write(text: string): void | Promise<void>;
}

let bridge: ClipboardBridge | undefined;
/** Set by the page (media/editor.js) once; used by every editor instance. */
export function setClipboardBridge(b: ClipboardBridge | undefined): void { bridge = b; }

/** A native clipboard event this soon after a host operation of the same kind is the same gesture. */
export const DEDUPE_MS = 1000;

/** Text a copy/cut takes: the selections joined by newlines, or whole lines for empty selections (Monaco's default). */
export function copyText(editor: Editor): { text: string; ranges: monaco.IRange[] } {
  const model = editor.getModel();
  const sels = editor.getSelections() ?? [];
  if (!model || !sels.length) return { text: '', ranges: [] };
  const eol = model.getEOL();
  if (sels.every((s) => s.isEmpty())) {
    const lines = [...new Set(sels.map((s) => s.startLineNumber))].sort((a, b) => a - b);
    const ranges = lines.map((l) => (l < model.getLineCount()
      ? new monaco.Range(l, 1, l + 1, 1)
      : new monaco.Range(l, 1, l, model.getLineMaxColumn(l))));
    return { text: lines.map((l) => model.getLineContent(l) + eol).join(''), ranges };
  }
  const nonEmpty = sels.filter((s) => !s.isEmpty()).sort((a, b) => a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn);
  return { text: nonEmpty.map((s) => model.getValueInRange(s)).join(eol), ranges: nonEmpty };
}

/** Replace every selection with text, as one undo step. */
export function insertText(editor: Editor, text: string): void {
  const sels = editor.getSelections();
  if (!sels?.length) return;
  editor.pushUndoStop();
  editor.executeEdits('plainwire.paste', sels.map((range) => ({ range, text, forceMoveMarkers: true })));
  editor.pushUndoStop();
}

async function readClipboard(): Promise<string | undefined> {
  if (bridge) {
    try { return await bridge.read(); } catch { /* fall through */ }
  }
  try { return await navigator.clipboard.readText(); } catch { return undefined; }
}

/** Wire Cut / Copy / Paste (keys and context menu) of one editor to the bridge. */
export function attach(editor: Editor, root: HTMLElement): void {
  const last = { paste: 0, copy: 0, cut: 0 };
  let nativePasteAt = 0;

  const paste = async () => {
    const started = Date.now();
    const text = await readClipboard();
    if (nativePasteAt >= started) return; // the native paste event already inserted it
    if (!text) return;
    insertText(editor, text);
    last.paste = Date.now();
    editor.focus();
  };
  const copy = async (cut: boolean) => {
    const { text, ranges } = copyText(editor);
    if (!text) return;
    last[cut ? 'cut' : 'copy'] = Date.now();
    if (cut && editor.getOption(monaco.editor.EditorOption.readOnly) !== true) {
      editor.pushUndoStop();
      editor.executeEdits('plainwire.cut', ranges.map((range) => ({ range, text: '' })));
      editor.pushUndoStop();
    }
    try {
      if (bridge) await bridge.write(text);
      else await navigator.clipboard.writeText(text);
    } catch { /* nothing more we can do */ }
  };

  // Native clipboard events (VS Code may still dispatch one for the same key press).
  const onNative = (kind: 'paste' | 'copy' | 'cut') => (e: Event) => {
    if (Date.now() - last[kind] < DEDUPE_MS) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (kind === 'paste') nativePasteAt = Date.now();
  };
  for (const k of ['paste', 'copy', 'cut'] as const) root.addEventListener(k, onNative(k), true);

  const K = monaco.KeyMod, C = monaco.KeyCode;
  editor.addAction({
    id: 'plainwire.cut', label: 'Cut', contextMenuGroupId: '9_cutcopypaste', contextMenuOrder: 1,
    keybindings: [K.CtrlCmd | C.KeyX, K.Shift | C.Delete], run: () => copy(true),
  });
  editor.addAction({
    id: 'plainwire.copy', label: 'Copy', contextMenuGroupId: '9_cutcopypaste', contextMenuOrder: 2,
    keybindings: [K.CtrlCmd | C.KeyC, K.CtrlCmd | C.Insert], run: () => copy(false),
  });
  editor.addAction({
    id: 'plainwire.paste', label: 'Paste', contextMenuGroupId: '9_cutcopypaste', contextMenuOrder: 3,
    keybindings: [K.CtrlCmd | C.KeyV, K.CtrlCmd | K.Shift | C.KeyV, K.Shift | C.Insert], run: () => paste(),
  });
}
