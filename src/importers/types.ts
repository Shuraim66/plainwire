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
