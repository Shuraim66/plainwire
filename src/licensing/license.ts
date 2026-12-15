/**
 * Offline license keys (docs/LICENSING.md).
 *
 * Key format: `PW1.<base64url payload JSON>.<base64url Ed25519 signature>`.
 * The signature covers the ASCII bytes `PW1.<payload part>`.
 *
 * Verification is local only: no network, no account, no telemetry. A key
 * that is missing, invalid or expired gives the free plan; the free core
 * never depends on a license.
 */
import { createPublicKey, KeyObject, verify } from 'node:crypto';

export const LICENSE_PREFIX = 'PW1';
export const MAX_LICENSE_LENGTH = 4096;

/**
 * Trusted license public keys (raw 32-byte Ed25519, base64).
 * Empty on purpose: no production key pair has been generated yet. Until the
 * owner adds one, every key verifies as invalid and Plainwire runs as free.
 */
export const LICENSE_PUBLIC_KEYS: readonly string[] = [];

export type Plan = 'free' | 'pro';

export interface LicensePayload {
  v: 1;
  /** License id (e.g. the Paddle transaction or subscription id). */
  id: string;
  plan: 'pro';
  /** Licensee label shown in the status (name or company). */
  name?: string;
  /** Issued at, seconds since epoch. */
  iat: number;
  /** Expiry, seconds since epoch. Absent means perpetual. */
  exp?: number;
}

export type LicenseState =
  | { status: 'none'; plan: 'free' }
  | { status: 'invalid'; plan: 'free'; reason: string }
  | { status: 'expired'; plan: 'free'; payload: LicensePayload; expiredAt: Date }
  | { status: 'valid'; plan: 'pro'; payload: LicensePayload; expiresAt?: Date };

const B64URL = /^[A-Za-z0-9_-]+$/;
// SPKI DER header for a raw Ed25519 public key (RFC 8410).
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function publicKeyFromRaw(b64: string): KeyObject {
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== 32) throw new Error('Ed25519 public key must be 32 bytes');
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

function parsePayload(o: unknown): LicensePayload | string {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'payload is not an object';
  const p = o as Record<string, unknown>;
  if (p.v !== 1) return 'unsupported license version';
  if (typeof p.id !== 'string' || !p.id || p.id.length > 200) return 'missing license id';
  if (p.plan !== 'pro') return 'unknown plan';
  if (typeof p.iat !== 'number' || !Number.isFinite(p.iat)) return 'missing issue time';
  if (p.exp !== undefined && (typeof p.exp !== 'number' || !Number.isFinite(p.exp))) return 'bad expiry';
  if (p.name !== undefined && (typeof p.name !== 'string' || p.name.length > 200)) return 'bad name';
  const out: LicensePayload = { v: 1, id: p.id, plan: 'pro', iat: p.iat };
  if (typeof p.name === 'string' && p.name) out.name = p.name;
  if (typeof p.exp === 'number') out.exp = p.exp;
  return out;
}

/**
 * Verify a license key against trusted public keys at time `now`.
 * Never throws; never touches the network.
 */
export function verifyLicense(key: string | undefined, publicKeys: readonly (string | KeyObject)[] = LICENSE_PUBLIC_KEYS, now: Date = new Date()): LicenseState {
  const k = (key ?? '').replace(/\s+/g, '');
  if (!k) return { status: 'none', plan: 'free' };
  const invalid = (reason: string): LicenseState => ({ status: 'invalid', plan: 'free', reason });
  if (k.length > MAX_LICENSE_LENGTH) return invalid('key is too long');
  const parts = k.split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX || !B64URL.test(parts[1]) || !B64URL.test(parts[2])) return invalid('not a Plainwire license key');
  const sig = Buffer.from(parts[2], 'base64url');
  if (sig.length !== 64) return invalid('bad signature');
  if (!publicKeys.length) return invalid('this build has no license public key');
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii');
  let ok = false;
  for (const pk of publicKeys) {
    try {
      if (verify(null, signed, typeof pk === 'string' ? publicKeyFromRaw(pk) : pk, sig)) {
        ok = true;
        break;
      }
    } catch {
      /* bad key entry: try the next */
    }
  }
  if (!ok) return invalid('signature does not match');
  let obj: unknown;
  try {
    obj = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return invalid('payload is not JSON');
  }
  const payload = parsePayload(obj);
  if (typeof payload === 'string') return invalid(payload);
  if (payload.exp !== undefined && now.getTime() >= payload.exp * 1000) return { status: 'expired', plan: 'free', payload, expiredAt: new Date(payload.exp * 1000) };
  return { status: 'valid', plan: 'pro', payload, ...(payload.exp !== undefined ? { expiresAt: new Date(payload.exp * 1000) } : {}) };
}

/** Pro features check. Everything in the free core must work regardless. */
export const isPro = (s: LicenseState): boolean => s.status === 'valid';

/** One-line status without the key itself. */
export function describeLicense(s: LicenseState): string {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  switch (s.status) {
    case 'none':
      return 'Free plan (no license key).';
    case 'invalid':
      return `Free plan: the license key is not valid (${s.reason}).`;
    case 'expired':
      return `Free plan: the Pro license${s.payload.name ? ` for ${s.payload.name}` : ''} expired on ${day(s.expiredAt)}. Everything free keeps working.`;
    case 'valid':
      return `Pro${s.payload.name ? ` - licensed to ${s.payload.name}` : ''}${s.expiresAt ? `, valid until ${day(s.expiresAt)}` : ' (perpetual)'}.`;
  }
}
