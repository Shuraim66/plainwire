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
