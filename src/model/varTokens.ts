/**
 * Pure helpers for variable highlighting in the editor URL bar.
 * media/editor.js mirrors tokenize() (it is a plain browser script, not bundled);
 * keep the regex in sync with model/variables.ts VAR_RE.
 */
import { isDefined, looksSecret, VarMap } from './variables';

export type Token = { kind: 'text'; text: string } | { kind: 'var'; text: string; name: string };

const VAR_RE = /\{\{\s*([A-Za-z0-9_.$-]+)\s*\}\}/g;

/** Split text into literal and {{var}} tokens. Concatenating token text reproduces the input. */
export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  for (const m of text.matchAll(VAR_RE)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ kind: 'text', text: text.slice(last, i) });
    out.push({ kind: 'var', text: m[0], name: m[1] });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

export interface VarInfo {
  name: string;
  resolved: boolean;
  /** Tooltip-safe preview. Never the real value for secret-looking names. */
  preview: string;
  secret: boolean;
}

export const MASK = '••••••';
const MAX_PREVIEW = 120;

/** Describe each variable for tooltips. Secret-looking names never expose values. */
export function describeVars(names: string[], ...maps: VarMap[]): VarInfo[] {
  const out: VarInfo[] = [];
  for (const name of [...new Set(names)]) {
    const secret = looksSecret(name);
    const map = maps.find((m) => Object.prototype.hasOwnProperty.call(m, name));
    if (!map && isDefined(name, ...maps)) {
      out.push({ name, resolved: true, preview: 'dynamic: a new value for every request', secret: false });
      continue;
    }
    if (!map) {
      out.push({ name, resolved: false, preview: '', secret });
      continue;
    }
    const v = map[name];
    const preview = secret ? MASK : v.length > MAX_PREVIEW ? v.slice(0, MAX_PREVIEW) + '...' : v;
    out.push({ name, resolved: true, preview, secret });
  }
  return out;
}

/** Unresolved names in first-seen order across several texts. */
export function unresolvedVars(texts: string[], ...maps: VarMap[]): string[] {
  const seen: string[] = [];
  for (const t of texts) {
    for (const tok of tokenize(t)) {
      if (tok.kind !== 'var' || seen.includes(tok.name)) continue;
      if (!isDefined(tok.name, ...maps)) seen.push(tok.name);
    }
  }
  return seen;
}

/** "1 unresolved variable: a" / "2 unresolved variables: a, b" / "" */
export function unresolvedLine(names: string[]): string {
  if (!names.length) return '';
  return `${names.length} unresolved variable${names.length === 1 ? '' : 's'}: ${names.join(', ')}`;
}
