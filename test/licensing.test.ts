import { createHmac, generateKeyPairSync, verify } from 'node:crypto';
import * as fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeLicense, isPro, LICENSE_PUBLIC_KEYS, LicensePayload, publicKeyFromRaw, verifyLicense } from '../src/licensing/license';
import { issueLicense, licenseFromPaddleEvent, verifyPaddleSignature } from '../src/licensing/issuer';

// Ephemeral test keys only; nothing here is a production key.
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const rawPub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
const other = generateKeyPairSync('ed25519');
const NOW = new Date('2026-12-15T00:00:00Z');
const t = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
const pay = (o: Partial<LicensePayload> = {}): LicensePayload => ({ v: 1, id: 'txn_01', plan: 'pro', name: 'Acme', iat: t('2026-01-01'), ...o });

describe('license verification (offline Ed25519)', () => {
  it('raw public key import matches RFC 8032 test vector 1', () => {
    const pk = publicKeyFromRaw(Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', 'hex').toString('base64'));
    const sig = Buffer.from('e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b', 'hex');
    expect(verify(null, Buffer.alloc(0), pk, sig)).toBe(true);
    expect(verify(null, Buffer.from('x'), pk, sig)).toBe(false);
  });

  it('valid, perpetual, expired, and expiry boundary', () => {
    const v = verifyLicense(issueLicense(pay({ exp: t('2027-01-01') }), privateKey), [rawPub], NOW);
    expect(v).toMatchObject({ status: 'valid', plan: 'pro' });
    expect(isPro(v)).toBe(true);
    expect(describeLicense(v)).toBe('Pro - licensed to Acme, valid until 2027-01-01.');
    expect(describeLicense(verifyLicense(issueLicense(pay(), privateKey), [rawPub], NOW))).toMatch(/perpetual/);
    const exp = verifyLicense(issueLicense(pay({ exp: t('2026-12-01') }), privateKey), [rawPub], NOW);
    expect(exp).toMatchObject({ status: 'expired', plan: 'free' });
    expect(isPro(exp)).toBe(false);
    expect(describeLicense(exp)).toMatch(/expired on 2026-12-01\. Everything free keeps working/);
    const edge = issueLicense(pay({ exp: t('2026-12-15') }), privateKey);
    expect(verifyLicense(edge, [rawPub], NOW).status).toBe('expired');
    expect(verifyLicense(edge, [rawPub], new Date(NOW.getTime() - 1000)).status).toBe('valid');
  });

  it('rejects tampering, wrong keys and junk, always as free, never throwing', () => {
    const key = issueLicense(pay({ exp: t('2026-12-01') }), privateKey);
    const [a, b, c] = key.split('.');
    const forged = Buffer.from(JSON.stringify(pay({ exp: t('2099-01-01') }))).toString('base64url');
    const cases: [string | undefined, RegExp | 'none'][] = [
      [undefined, 'none'],
      ['  ', 'none'],
      [`${a}.${forged}.${c}`, /signature does not match/],
      [issueLicense(pay(), other.privateKey), /signature does not match/],
      ['PW2.' + b + '.' + c, /not a Plainwire license/],
      ['hello', /not a Plainwire license/],
      [`${a}.${b}.AAAA`, /bad signature/],
      ['PW1.' + 'A'.repeat(5000) + '.' + c, /too long/],
      [issueLicense({ ...pay(), plan: 'team' } as unknown as LicensePayload, privateKey), /unknown plan/],
    ];
    for (const [k, want] of cases) {
      const s = verifyLicense(k, [rawPub], NOW);
      expect(s.plan).toBe('free');
      if (want === 'none') expect(s.status).toBe('none');
      else expect(s.status === 'invalid' && s.reason).toMatch(want);
    }
    // whitespace/newlines from email copy-paste are tolerated
    expect(verifyLicense(key.replace(/(.{20})/g, '$1\n '), [rawPub], new Date('2026-06-01')).status).toBe('valid');
    // a bad trusted-key entry is skipped, not fatal
    expect(verifyLicense(issueLicense(pay(), privateKey), ['bad', rawPub], NOW).status).toBe('valid');
  });

  it('ships without a production key: every key is free in this build', () => {
    expect(LICENSE_PUBLIC_KEYS).toEqual([]);
    expect(verifyLicense(issueLicense(pay(), privateKey))).toMatchObject({ status: 'invalid', plan: 'free', reason: 'this build has no license public key' });
  });

  it('license code never phones home and the issuer is not bundled', () => {
    const src = fs.readFileSync('src/licensing/license.ts', 'utf8');
    expect(src).not.toMatch(/\b(fetch|http|https|undici|net|dns)\b\s*[(.]|require\(['"](node:)?(http|https|net)|from ['"](node:)?(http|https|net|dns|undici)['"]/);
    expect(fs.readFileSync('src/extension.ts', 'utf8')).not.toMatch(/licensing\/issuer/);
    if (fs.existsSync('dist/extension.js')) expect(fs.readFileSync('dist/extension.js', 'utf8')).not.toContain('Paddle-Signature');
  });
});

describe('Paddle fulfillment (issuer side, not bundled)', () => {
  const secret = 'pdl_ntfset_test_secret';
  const body = JSON.stringify({ event_type: 'transaction.completed', data: { id: 'txn_123', items: [{ price: { id: 'pri_pro_year' } }] } });
  const ts = String(Math.floor(NOW.getTime() / 1000));
  const h1 = createHmac('sha256', secret).update(`${ts}:${body}`).digest('hex');

  it('verifies Paddle-Signature (ts;h1) with tolerance, tampering and secret rotation', () => {
    expect(verifyPaddleSignature(body, `ts=${ts};h1=${h1}`, secret, NOW)).toBe(true);
    expect(verifyPaddleSignature(body, `ts=${ts};h1=${'0'.repeat(64)};h1=${h1}`, secret, NOW)).toBe(true);
    expect(verifyPaddleSignature(body + ' ', `ts=${ts};h1=${h1}`, secret, NOW)).toBe(false);
    expect(verifyPaddleSignature(body, `ts=${ts};h1=${h1}`, 'other', NOW)).toBe(false);
    expect(verifyPaddleSignature(body, `ts=${ts};h1=${h1}`, secret, new Date(NOW.getTime() + 60_000))).toBe(false);
    expect(verifyPaddleSignature(body, undefined, secret, NOW)).toBe(false);
    expect(verifyPaddleSignature(body, `h1=${h1}`, secret, NOW)).toBe(false);
    expect(verifyPaddleSignature(body, `ts=${ts};h1=zz`, secret, NOW)).toBe(false);
  });

  it('issues a verifiable key only for configured Pro prices', () => {
    const cfg = { privateKey, prices: { pri_pro_year: { days: 365 }, pri_pro_life: {} } };
    const got = licenseFromPaddleEvent(JSON.parse(body), cfg, NOW)!;
    expect(got.payload).toEqual({ v: 1, id: 'txn_123', plan: 'pro', iat: t('2026-12-15'), exp: t('2026-12-15') + 365 * 86400 });
    expect(verifyLicense(got.key, [rawPub], NOW).status).toBe('valid');
    expect(verifyLicense(got.key, [rawPub], new Date('2028-01-01')).status).toBe('expired');
    expect(licenseFromPaddleEvent({ event_type: 'transaction.created', data: { id: 'x', items: [{ price: { id: 'pri_pro_year' } }] } }, cfg, NOW)).toBeUndefined();
    expect(licenseFromPaddleEvent({ event_type: 'transaction.completed', data: { id: 'x', items: [{ price: { id: 'pri_other' } }] } }, cfg, NOW)).toBeUndefined();
    expect(licenseFromPaddleEvent(null, cfg, NOW)).toBeUndefined();
    const life = licenseFromPaddleEvent({ event_type: 'transaction.completed', data: { id: 'y', items: [{ price: { id: 'pri_pro_life' } }] } }, cfg, NOW)!;
    expect(life.payload.exp).toBeUndefined();
  });
});
