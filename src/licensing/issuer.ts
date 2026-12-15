/**
 * License issuing for a Paddle fulfillment webhook (docs/LICENSING.md).
 * NOT bundled into the extension (nothing in src/extension.ts imports it);
 * meant for a small server the owner runs. No keys are generated here and no
 * Paddle account is created or called: this only verifies an incoming webhook
 * and signs a license with a private key the caller supplies.
 */
import { createHmac, KeyObject, sign, timingSafeEqual } from 'node:crypto';
import { LICENSE_PREFIX, LicensePayload } from './license';

/** Sign a license payload with an Ed25519 private key. */
export function issueLicense(payload: LicensePayload, privateKey: KeyObject): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signed = `${LICENSE_PREFIX}.${body}`;
  return `${signed}.${sign(null, Buffer.from(signed, 'ascii'), privateKey).toString('base64url')}`;
}

/**
 * Verify a Paddle Billing webhook `Paddle-Signature` header
 * (`ts=<unix>;h1=<hex HMAC-SHA256 of "<ts>:<raw body>">`, per Paddle's public docs).
 * `rawBody` must be the exact bytes received. Rejects stale timestamps.
 */
export function verifyPaddleSignature(rawBody: string | Buffer, header: string | undefined, secret: string, now: Date = new Date(), toleranceSec = 5): boolean {
  if (!header || !secret) return false;
  const parts = new Map<string, string[]>();
  for (const kv of header.split(';')) {
    const i = kv.indexOf('=');
    if (i <= 0) continue;
    const k = kv.slice(0, i).trim();
    parts.set(k, [...(parts.get(k) ?? []), kv.slice(i + 1).trim()]);
  }
  const ts = parts.get('ts')?.[0];
  const sigs = parts.get('h1') ?? [];
  if (!ts || !/^\d+$/.test(ts) || !sigs.length) return false;
  if (Math.abs(now.getTime() / 1000 - Number(ts)) > toleranceSec) return false;
  const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const want = createHmac('sha256', secret).update(Buffer.concat([Buffer.from(`${ts}:`, 'utf8'), body])).digest();
  return sigs.some((h) => /^[0-9a-f]{64}$/i.test(h) && timingSafeEqual(Buffer.from(h, 'hex'), want));
}

export interface FulfillmentConfig {
  privateKey: KeyObject;
  /** Paddle price ids that grant Pro, with license length in days (undefined = perpetual). */
  prices: Record<string, { days?: number }>;
}

/**
 * Turn a verified `transaction.completed` event into a license key, or
 * undefined when the event does not buy a Pro price. Pure: the caller
 * delivers the key (e.g. by email) and stores what it needs.
 */
export function licenseFromPaddleEvent(event: unknown, cfg: FulfillmentConfig, now: Date = new Date()): { key: string; payload: LicensePayload } | undefined {
  const e = event as { event_type?: unknown; data?: { id?: unknown; items?: { price?: { id?: unknown } }[] } };
  if (e?.event_type !== 'transaction.completed' || typeof e.data?.id !== 'string') return undefined;
  const items = Array.isArray(e.data.items) ? e.data.items : [];
  const hit = items.map((i) => (typeof i?.price?.id === 'string' ? cfg.prices[i.price.id] : undefined)).find(Boolean);
  if (!hit) return undefined;
  const iat = Math.floor(now.getTime() / 1000);
  const payload: LicensePayload = { v: 1, id: e.data.id, plan: 'pro', iat };
  if (hit.days !== undefined) payload.exp = iat + hit.days * 86400;
  return { key: issueLicense(payload, cfg.privateKey), payload };
}
