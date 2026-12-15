import { ApiRequest } from '../model/schema';
import { VarMap } from '../model/variables';

export interface ImportFolder {
  name: string;
  folders: ImportFolder[];
  requests: ApiRequest[];
}

export interface ImportEnvironment {
  name: string;
  vars: VarMap;
  /** Variables whose values could not be imported (e.g. encrypted at source). */
  unreadable: string[];
  /** Variables the source marked as secret. */
  secretKeys?: string[];
}

export interface ImportResult {
  source: string;
  collections: ImportFolder[];
  environments: ImportEnvironment[];
  warnings: string[];
  skipped: string[];
  /**
   * Variable names the user must fill in (e.g. OpenAPI security placeholders).
   * Written to `.env` as commented `# KEY=` lines so they stay unresolved
   * (and block sending with a named message) until a value is set.
   */
  dotenvHints?: string[];
}

export function emptyResult(source: string): ImportResult {
  return { source, collections: [], environments: [], warnings: [], skipped: [] };
}

export function countRequests(f: ImportFolder): number {
  return f.requests.length + f.folders.reduce((n, c) => n + countRequests(c), 0);
}

export function countFolders(f: ImportFolder): number {
  return f.folders.length + f.folders.reduce((n, c) => n + countFolders(c), 0);
}

/**
 * Warning for imported file uploads: the path is kept as-is (never read at
 * import). Paths from another machine usually need updating, and files
 * outside the workspace need confirmation on every send.
 */
export function fileImportNote(name: string, paths: string[]): string {
  return `"${name}": ${paths.length} file upload(s) imported with the original path (${paths.join(', ')}); the file is only read when sending. Update the path if it was on another machine; files outside the workspace folder need confirmation on each send.`;
}

/** Environments whose baseUrl is relative ("/api/v1") or empty: the user is asked for the origin. */
export function relativeBaseUrls(results: ImportResult[]): { result: number; env: number; url: string }[] {
  const out: { result: number; env: number; url: string }[] = [];
  results.forEach((r, ri) => r.environments.forEach((e, ei) => {
    const u = e.vars.baseUrl;
    if (u !== undefined && !/^[a-z][a-z0-9+.-]*:\/\//i.test(u) && !/\{\{/.test(u)) out.push({ result: ri, env: ei, url: u });
  }));
  return out;
}

/** Join an origin ("http://localhost:8080/") and a relative server path ("/api/v1"). */
export function joinBaseUrl(origin: string, rel: string): string {
  const o = origin.trim().replace(/\/+$/, '');
  const r = rel.trim().replace(/\/+$/, '');
  if (!r) return o;
  return o + (r.startsWith('/') ? r : '/' + r);
}

/** Set a relative environment baseUrl to origin + path, and replace the importer's "edit it by hand" warning. */
export function applyBaseUrl(results: ImportResult[], at: { result: number; env: number; url: string }, origin: string): void {
  const r = results[at.result];
  const full = joinBaseUrl(origin, at.url);
  r.environments[at.env].vars.baseUrl = full;
  r.warnings = r.warnings.filter((w) => !(w.includes(`"${at.url}"`) && /not an absolute http\(s\) URL/.test(w)));
  r.warnings.push(`Server "${at.url || '(empty)'}" is relative; environment "${r.environments[at.env].name}" uses baseUrl ${full} (entered at import).`);
}
