/**
 * Data files for data-driven runs (CSV with a header row, or a JSON array of
 * flat objects). Each row becomes a variable map for one iteration.
 * Contract shared with cli/internal/data (docs/DATA_RUNS.md):
 * - CSV: RFC 4180 (csv-parse, MIT), first row = variable names (trimmed),
 *   UTF-8 BOM stripped, empty lines skipped, every row must have the header's
 *   column count.
 * - JSON: an array of objects. Strings as-is; numbers like JavaScript
 *   String(n); booleans "true"/"false"; null ""; arrays/objects as JSON text.
 * - Empty or invalid names, duplicate names and more than MAX_ROWS rows are errors.
 */
import { parse } from 'csv-parse/sync';
import type { VarMap } from '../model/variables';

export const MAX_ROWS = 10000;
export const MAX_DATA_BYTES = 10 * 1024 * 1024;
const NAME_RE = /^[A-Za-z0-9_.$-]+$/;

export class DataFileError extends Error {}

function checkNames(names: string[]): void {
  const seen = new Set<string>();
  for (const n of names) {
    if (!n) throw new DataFileError('Data file: a column has an empty name.');
    if (!NAME_RE.test(n)) throw new DataFileError(`Data file: "${n}" is not a valid variable name (letters, digits, _ . $ - only).`);
    if (n === '__proto__' || n === 'constructor' || n === 'prototype') throw new DataFileError(`Data file: "${n}" is not allowed as a variable name.`);
    if (seen.has(n)) throw new DataFileError(`Data file: duplicate column "${n}".`);
    seen.add(n);
  }
}

function jsonValue(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

/** Parse data file text. `kind` from the file extension (.csv / .json). */
export function parseDataFile(text: string, kind: 'csv' | 'json'): VarMap[] {
  if (text.length > MAX_DATA_BYTES) throw new DataFileError('Data file is larger than 10 MB.');
  text = text.replace(/^\uFEFF/, '');
  let rows: VarMap[];
  if (kind === 'json') {
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch (e) {
      throw new DataFileError(`Data file is not valid JSON: ${(e as Error).message}`);
    }
    if (!Array.isArray(v)) throw new DataFileError('Data file: JSON must be an array of objects, e.g. [{"id": 1}, {"id": 2}].');
    rows = v.map((o, i) => {
      if (!o || typeof o !== 'object' || Array.isArray(o)) throw new DataFileError(`Data file: item ${i + 1} is not an object.`);
      const keys = Object.keys(o);
      checkNames(keys);
      const m: VarMap = Object.create(null);
      for (const k of keys) m[k] = jsonValue((o as Record<string, unknown>)[k]);
      return { ...m };
    });
  } else {
    let recs: string[][];
    try {
      recs = parse(text, { skip_empty_lines: true, relax_column_count: false }) as string[][];
    } catch (e) {
      throw new DataFileError(`Data file is not valid CSV: ${(e as Error).message}`);
    }
    if (!recs.length) throw new DataFileError('Data file is empty.');
    const names = recs[0].map((n) => n.trim());
    checkNames(names);
    rows = recs.slice(1).map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? ''])));
  }
  if (rows.length > MAX_ROWS) throw new DataFileError(`Data file has ${rows.length} rows; the limit is ${MAX_ROWS}.`);
  return rows;
}

export function dataKind(file: string): 'csv' | 'json' | undefined {
  const f = file.toLowerCase();
  return f.endsWith('.csv') ? 'csv' : f.endsWith('.json') ? 'json' : undefined;
}
