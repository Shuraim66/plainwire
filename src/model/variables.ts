/** {{var}} substitution and .env parsing. Pure functions, no I/O. */

export type VarMap = Record<string, string>;

const VAR_RE = /\{\{\s*([A-Za-z0-9_.$-]+)\s*\}\}/g;

export interface SubstituteResult {
  text: string;
  missing: string[];
}

/**
 * Marker map that turns on dynamic variables ({{$uuid}}, {{$guid}}, {{$timestamp}},
 * {{$randomInt}}, {{$vu}}, {{$iteration}}) for a substitution. Send paths add it
 * to their maps; exports (cURL, snippets) do not, so they keep {{$uuid}} as text.
 * The key holds a NUL byte, so it can never collide with a real variable name.
 * Mirrors model.DynamicMarker in the Go CLI (test/fixtures/parity/dynamic.json).
 */
export const DYNAMIC_KEY = '\u0000dynamic';
export const DYNAMIC_VARS: VarMap = Object.freeze({ [DYNAMIC_KEY]: '1' }) as VarMap;

/** Names of the built-in dynamic variables. $guid is an alias of $uuid (Postman). */
export const DYNAMIC_NAMES = ['$uuid', '$guid', '$timestamp', '$randomInt', '$vu', '$iteration'] as const;
export const isDynamicName = (name: string): boolean => (DYNAMIC_NAMES as readonly string[]).includes(name);

/**
 * Value of a dynamic variable, evaluated fresh at every occurrence.
 * $vu and $iteration come from a load run (a map defining them wins); in a
 * single send they are 1 (first VU, first iteration). Undefined for unknown names.
 */
export function dynamicValue(name: string): string | undefined {
  switch (name) {
    case '$uuid':
    case '$guid':
      return globalThis.crypto.randomUUID();
    case '$timestamp':
      return String(Math.floor(Date.now() / 1000));
    case '$randomInt':
      return String(Math.floor(Math.random() * 1001));
    case '$vu':
    case '$iteration':
      return '1';
    default:
      return undefined;
  }
}

const dynamicOn = (maps: VarMap[]) => maps.some((m) => Object.prototype.hasOwnProperty.call(m, DYNAMIC_KEY));

/**
 * Replace {{name}} with values from the first map (in order) that defines it.
 * With DYNAMIC_VARS among the maps, {{$uuid}} and the other built-ins are
 * generated fresh per occurrence (a map that defines the name still wins).
 * Unknown variables, including unknown {{$names}}, are left untouched and
 * reported in `missing`. Single-pass: values are not re-expanded.
 */
export function substitute(text: string, ...maps: VarMap[]): SubstituteResult {
  const missing: string[] = [];
  const dyn = dynamicOn(maps);
  const out = text.replace(VAR_RE, (whole, name: string) => {
    for (const m of maps) {
      if (Object.prototype.hasOwnProperty.call(m, name)) return m[name];
    }
    if (dyn) {
      const v = dynamicValue(name);
      if (v !== undefined) return v;
    }
    if (!missing.includes(name)) missing.push(name);
    return whole;
  });
  return { text: out, missing };
}

/** True when `name` resolves in these maps (incl. dynamic built-ins when enabled). */
export function isDefined(name: string, ...maps: VarMap[]): boolean {
  return maps.some((m) => Object.prototype.hasOwnProperty.call(m, name)) || (dynamicOn(maps) && isDynamicName(name));
}

export function listVariables(text: string): string[] {
  const names = new Set<string>();
  for (const m of text.matchAll(VAR_RE)) names.add(m[1]);
  return [...names];
}

/**
 * Parse dotenv text. Supports comments, `export KEY=`, single/double quotes,
 * \n escapes inside double quotes, and inline `#` comments for unquoted values.
 */
export function parseDotenv(text: string): VarMap {
  const out: VarMap = {};
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (const line0 of lines) {
    let line = line0.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) continue;
    let val = line.slice(eq + 1).trim();
    if (val.startsWith('"')) {
      const end = val.lastIndexOf('"');
      val = end > 0 ? val.slice(1, end) : val.slice(1);
      const esc: Record<string, string> = { n: '\n', r: '\r', t: '\t' };
      val = val.replace(/\\(.)/g, (_m, c: string) => esc[c] ?? c);
    } else if (val.startsWith("'")) {
      const end = val.lastIndexOf("'");
      val = end > 0 ? val.slice(1, end) : val.slice(1);
    } else {
      const hash = val.search(/\s#/);
      if (hash >= 0) val = val.slice(0, hash).trim();
    }
    out[key] = val;
  }
  return out;
}

export function serializeDotenv(vars: VarMap, header?: string): string {
  const lines: string[] = [];
  if (header) for (const h of header.split(/\r\n?|\n/)) lines.push(`# ${h}`);
  for (const [k, v] of Object.entries(vars)) {
    // Always quote so a value can never inject lines or be shell-expanded if
    // the file is ever sourced. Single quotes are literal in both shells and
    // our parser; fall back to escaped double quotes when needed.
    if (!/['\r\n]/.test(v)) lines.push(`${k}='${v}'`);
    else lines.push(`${k}="${v.replace(/[\\"$`]/g, (c) => '\\' + c).replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`);
  }
  return lines.join('\n') + '\n';
}

/** Heuristic: does a variable name look like it holds a secret? */
export function looksSecret(name: string): boolean {
  return /(secret|token|password|passwd|pwd|api[-_]?key|apikey|private|credential|auth|session|cookie|client[-_]?secret)/i.test(name);
}

/** Closest defined variable differing only in case or -/_ (baseURL vs baseUrl), if any. */
export function similarVariable(name: string, ...maps: VarMap[]): string | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[-_]/g, '');
  const want = norm(name);
  for (const m of maps) for (const k of Object.keys(m)) if (k !== name && norm(k) === want) return k;
  return undefined;
}

/** Human message naming unresolved {{vars}}, with a case-mismatch hint when a similar one exists. */
export function unresolvedMessage(missing: string[], ...maps: VarMap[]): string {
  const parts = missing.map((v) => {
    const s = similarVariable(v, ...maps);
    return s ? `{{${v}}} (did you mean {{${s}}}?)` : `{{${v}}}`;
  });
  return `Unresolved variable${missing.length === 1 ? '' : 's'}: ${parts.join(', ')}. Define ${missing.length === 1 ? 'it' : 'them'} in the active environment or .env; nothing was sent.`;
}

/**
 * Path params: {{names}} in the path part of a URL (after the scheme://host or a
 * leading {{baseUrl}}-style variable, before ? or #), in order, without duplicates.
 * Mirrored in media/editor.js pathVarNames(); keep in sync.
 */
export function pathVariables(url: string): string[] {
  const end = url.search(/[?#]/);
  let p = (end >= 0 ? url.slice(0, end) : url).trim();
  const host = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(p);
  if (host) p = p.slice(host[0].length);
  else p = p.replace(/^\{\{\s*[A-Za-z0-9_.$-]+\s*\}\}/, '');
  // {{$uuid}} and other dynamic/built-in names are not path params.
  return listVariables(p).filter((n) => !n.startsWith('$'));
}
