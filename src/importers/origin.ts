/** Field hashes for OpenAPI sync (docs/OPENAPI_SYNC.md). */
import { createHash } from 'node:crypto';
import { ApiRequest, serializeRequest } from '../model/schema';

/** Fields sync may update. Name, seq, expect, capture, settings, mock and anything else are never touched. */
export const SYNC_FIELDS = ['method', 'url', 'params', 'headers', 'body', 'auth', 'docs'] as const;
export type SyncField = (typeof SYNC_FIELDS)[number];

/** Canonical (serialized) form of each sync field. */
export function syncFieldValues(req: ApiRequest): Record<SyncField, unknown> {
  const o = JSON.parse(serializeRequest(req)) as Record<string, unknown>;
  const out = {} as Record<SyncField, unknown>;
  for (const f of SYNC_FIELDS) out[f] = o[f] ?? null;
  return out;
}

export function hashValue(v: unknown): string {
  return createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
}

export function fieldHashes(req: ApiRequest): Record<SyncField, string> {
  const vals = syncFieldValues(req);
  const out = {} as Record<SyncField, string>;
  for (const f of SYNC_FIELDS) out[f] = hashValue(vals[f]);
  return out;
}

/** Record the request's current content as the sync base (call after secret scrubbing). */
export function stampBase(req: ApiRequest): void {
  if (req.origin) req.origin.base = fieldHashes(req);
}
