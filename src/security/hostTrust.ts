/**
 * First-send host confirmation (QA finding 5). Pure logic, no vscode import,
 * so it is unit-testable. The vscode glue lives in src/ui/hostGate.ts.
 *
 * Never put variable VALUES in anything built here: only names.
 */
import { ApiRequest } from '../model/schema';
import { listVariables, VarMap } from '../model/variables';
import { buildRequest } from '../http/build';
import { buildTokenRequest } from '../auth/oauth2';

export const TRUSTED_HOSTS_KEY = 'plainwire.trustedHosts';

/** Hostnames trusted without prompting (local dev). Any port, http or https. */
export const BUILTIN_TRUSTED_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'] as const;

export type OriginResult = { ok: true; origin: string; hostname: string } | { ok: false; reason: string };

/** Origin (scheme + host + port) of a final, substituted URL. */
export function extractOrigin(url: string): OriginResult {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, reason: 'invalid URL' };
  }
  // ws/wss (WebSocket) and grpc/grpcs (gRPC) are gated as their own origins: trusting https://h does not trust wss://h or grpcs://h.
  if (!['http:', 'https:', 'ws:', 'wss:', 'grpc:', 'grpcs:'].includes(u.protocol)) return { ok: false, reason: `unsupported scheme ${u.protocol}` };
  if (!u.hostname) return { ok: false, reason: 'missing host' };
  // URL.origin is "null" for non-special schemes (grpc:, grpcs:), so build it from scheme + host.
  const origin = u.protocol === 'grpc:' || u.protocol === 'grpcs:' ? `${u.protocol}//${u.host.toLowerCase()}` : u.origin;
  return { ok: true, origin, hostname: u.hostname.toLowerCase() };
}

export function isBuiltinTrusted(hostname: string): boolean {
  return (BUILTIN_TRUSTED_HOSTNAMES as readonly string[]).includes(hostname.toLowerCase());
}

export function isTrusted(origin: OriginResult, trusted: readonly string[]): boolean {
  if (!origin.ok) return false;
  return isBuiltinTrusted(origin.hostname) || trusted.includes(origin.origin);
}

/** Names of variables the request references that are defined in the maps (env / .env). */
export function referencedEnvVarNames(req: ApiRequest, maps: VarMap[]): string[] {
  const names = listVariables(JSON.stringify(req));
  return names.filter((n) => maps.some((m) => Object.prototype.hasOwnProperty.call(m, n))).sort();
}

export interface UntrustedOrigin {
  origin: string;
  requestNames: string[];
  varNames: string[];
}

/**
 * Distinct untrusted origins across the given requests, in first-seen order.
 * Requests whose URL is invalid after substitution are skipped: they cannot be
 * sent (send rejects them), so there is nothing to confirm.
 */
export function collectUntrusted(
  reqs: { name: string; request: ApiRequest }[],
  maps: VarMap[],
  trusted: readonly string[],
): UntrustedOrigin[] {
  const byOrigin = new Map<string, UntrustedOrigin>();
  for (const { name, request } of reqs) {
    const urls: { url: string; label: string }[] = [];
    // OAuth2: the token endpoint receives the client credentials, so it is gated too (checked first: it is contacted first).
    if (request.auth.type === 'oauth2') {
      const t = buildTokenRequest(request.auth, maps);
      // Authorization code: the sign-in page receives the client id and scopes in the browser.
      if (t.resolved.grant === 'authorization_code' && t.resolved.authUrl) urls.push({ url: t.resolved.authUrl, label: `${name} (OAuth2 sign-in)` });
      urls.push({ url: t.url, label: `${name} (OAuth2 token)` });
    }
    urls.push({ url: buildRequest(request, maps).url, label: name });
    for (const { url, label } of urls) {
      const o = extractOrigin(url);
      if (!o.ok || isTrusted(o, trusted)) continue;
      let e = byOrigin.get(o.origin);
      if (!e) byOrigin.set(o.origin, (e = { origin: o.origin, requestNames: [], varNames: [] }));
      if (!e.requestNames.includes(label)) e.requestNames.push(label);
      for (const v of referencedEnvVarNames(request, maps)) if (!e.varNames.includes(v)) e.varNames.push(v);
    }
  }
  return [...byOrigin.values()];
}

const capList = (xs: string[], max: number) => (xs.length <= max ? xs.join(', ') : `${xs.slice(0, max).join(', ')} and ${xs.length - max} more`);

/** Modal text. Contains origins, request names and variable names only. */
export function buildPromptMessage(untrusted: UntrustedOrigin[], maxOrigins = 5): string {
  if (untrusted.length === 1) {
    const u = untrusted[0];
    const vars = u.varNames.length
      ? `It uses environment variables: ${capList(u.varNames, 10)}. Their values will be sent to this host.`
      : 'It does not reference environment variables.';
    return `Plainwire has not sent to ${u.origin} from this workspace before.\n\nRequest: ${capList(u.requestNames, 5)}\n${vars}\n\nOnly continue if you trust this host and the request file.`;
  }
  const lines = untrusted.slice(0, maxOrigins).map((u) => {
    const vars = u.varNames.length ? ` - uses ${capList(u.varNames, 5)}` : '';
    return `- ${u.origin} (${capList(u.requestNames, 3)})${vars}`;
  });
  if (untrusted.length > maxOrigins) lines.push(`- and ${untrusted.length - maxOrigins} more host(s)`);
  const anyVars = untrusted.some((u) => u.varNames.length);
  return `This run sends to ${untrusted.length} host(s) Plainwire has not sent to from this workspace before:\n\n${lines.join('\n')}\n\n${anyVars ? 'Environment variable values listed above will be sent to these hosts. ' : ''}No request is sent until you confirm.`;
}

export function addTrusted(current: readonly string[], origins: string[]): string[] {
  const out = [...current];
  for (const o of origins) if (!out.includes(o)) out.push(o);
  return out;
}
