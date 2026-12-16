/**
 * "Copy as grpcurl" (https://github.com/fullstorydev/grpcurl). Like Copy as
 * cURL, {{variables}} are left unresolved so secrets never reach the
 * clipboard. No grpc import (pure string building).
 */
import type { ApiRequest } from '../model/schema';

const q = (s: string) => (/^[A-Za-z0-9_./:@=,+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export function toGrpcurl(req: ApiRequest): string {
  const notes: string[] = [];
  const args: string[] = ['grpcurl'];
  let target = req.url.trim();
  const m = /^(grpcs?):\/\/([^/?#]+)/i.exec(target);
  const tls = m ? m[1].toLowerCase() === 'grpcs' : false;
  if (m) target = m[2];
  else notes.push('URL is not grpc:// or grpcs://; check the address');
  if (!tls) args.push('-plaintext');
  const st = req.settings ?? {};
  if (tls && st.verifySsl === false) args.push('-insecure');
  const cc = st.clientCert;
  if (cc?.cert) args.push('-cert', q(cc.cert));
  if (cc?.key) args.push('-key', q(cc.key));
  if (cc?.ca) args.push('-cacert', q(cc.ca));
  if (cc?.pfx) notes.push('PKCS#12 client certificate not supported by grpcurl; convert it to PEM cert + key');
  if (cc?.passphrase) notes.push('grpcurl needs an unencrypted key file');
  if (st.timeoutMs) args.push('-max-time', String(Math.max(1, Math.ceil(st.timeoutMs / 1000))));
  const g = req.grpc ?? { service: '', method: '' };
  for (const p of g.importPaths ?? []) args.push('-import-path', q(p));
  for (const p of g.protoFiles ?? []) args.push('-proto', q(p));
  for (const h of req.headers) if (h.name && h.enabled !== false) args.push('-H', q(`${h.name.toLowerCase()}: ${h.value}`));
  const a = req.auth;
  if (a.type === 'bearer') args.push('-H', q(`authorization: ${a.prefix ?? 'Bearer'} ${a.token}`));
  else if (a.type !== 'none') notes.push(`${a.type} auth not included; add an authorization header with -H`);
  if (g.compression) notes.push(`grpcurl has no request compression flag (${g.compression} not applied)`);
  const body = req.body.type === 'json' ? (req.body.content ?? '').trim() : '';
  if (body && body !== '{}') args.push('-d', q(body));
  args.push(q(target || 'HOST:PORT'), q(g.service && g.method ? `${g.service}/${g.method}` : 'SERVICE/METHOD'));
  return (notes.length ? notes.map((n) => `# ${n}`).join('\n') + '\n' : '') + args.join(' ');
}
