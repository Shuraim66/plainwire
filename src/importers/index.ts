import * as fs from 'node:fs';
import { importPostmanCollection, importPostmanEnvironment, isPostmanCollection, isPostmanEnvironment, isPostmanV1Collection } from './postman';
import { importThunderDir, importThunderJson, isThunderExport } from './thunder';
import { emptyResult, ImportResult } from './types';
import { importOpenApiText, looksLikeOpenApiText, MAX_OPENAPI_BYTES } from './openapi';

export type DetectedKind = 'thunder-export' | 'thunder-legacy-array' | 'postman-collection' | 'postman-v1-collection' | 'postman-environment' | 'unknown';

/* eslint-disable @typescript-eslint/no-explicit-any */
export function detectKind(json: any): DetectedKind {
  if (isPostmanCollection(json)) return 'postman-collection';
  if (isThunderExport(json)) return 'thunder-export';
  if (Array.isArray(json) && json.length && json.every((x) => x && typeof x === 'object' && ('colName' in x || 'environmentName' in x || ('data' in x && 'name' in x)))) {
    return 'thunder-legacy-array';
  }
  if (isPostmanEnvironment(json)) return 'postman-environment';
  if (isPostmanV1Collection(json)) return 'postman-v1-collection';
  return 'unknown';
}

/** Import any supported file or Thunder data folder. Never writes to `p`. */
export function importPath(p: string): ImportResult {
  if (fs.statSync(p).isDirectory()) return importThunderDir(p);
  let json: unknown;
  try {
    json = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    const r = emptyResult(p);
    r.skipped.push(`${p}: not valid JSON (${(e as Error).message})`);
    return r;
  }
  switch (detectKind(json)) {
    case 'postman-collection':
      return importPostmanCollection(json, p);
    case 'postman-environment':
      return importPostmanEnvironment(json, p);
    case 'thunder-export':
    case 'thunder-legacy-array':
      return importThunderJson(json, p);
    case 'postman-v1-collection': {
      const r = emptyResult(p);
      r.skipped.push(`${p}: Postman v1 collection format is not supported; re-export it from Postman as Collection v2.1`);
      return r;
    }
    default: {
      const r = emptyResult(p);
      r.skipped.push(`${p}: format not recognized (expected Thunder Client export, Postman v2.1 collection, Postman environment, or OpenAPI 3.x)`);
      return r;
    }
  }
}

/**
 * Like importPath, plus OpenAPI 3.0 / 3.1 (JSON or YAML). Reads only `p`;
 * $refs to other files or URLs are never followed.
 */
export async function importPathAsync(p: string): Promise<ImportResult> {
  const st = fs.statSync(p);
  if (st.isDirectory()) return importThunderDir(p);
  if (st.size > MAX_OPENAPI_BYTES) {
    const r = emptyResult(p);
    r.skipped.push(`${p}: file is larger than ${MAX_OPENAPI_BYTES / 1024 / 1024} MB`);
    return r;
  }
  const text = fs.readFileSync(p, 'utf8');
  if (/\.ya?ml$/i.test(p)) return importOpenApiText(text, p);
  try {
    const json = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (json && typeof json === 'object' && !Array.isArray(json) && ('openapi' in json || 'swagger' in json)) return importOpenApiText(text, p);
  } catch {
    /* not JSON: maybe YAML OpenAPI under another extension */
    if (looksLikeOpenApiText(text.slice(0, 4096))) return importOpenApiText(text, p);
  }
  return importPath(p);
}
