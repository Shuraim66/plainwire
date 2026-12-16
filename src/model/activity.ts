/**
 * Activity (send history across requests): pure model. Entries hold only
 * already-redacted text (the URL as sent, masked by the session redactor),
 * the request file path relative to the workspace, and the outcome.
 */
export interface ActivityEntry {
  id: number;
  /** ISO time of the send. */
  at: string;
  /** Request file, relative to the workspace root (forward slashes). */
  file: string;
  name: string;
  method: string;
  /** Resolved URL as sent, redacted. */
  url: string;
  /** HTTP status, 0 when no response (network error, cancelled). */
  status: number;
  timeMs: number;
  error: boolean;
  env: string | null;
  /** Where the send came from; omitted = the request editor. */
  source?: 'runner' | 'load' | 'stream';
}

export const ACTIVITY_MAX = 200;

/** Newest first, capped. Ids keep increasing. */
export function addActivity(list: ActivityEntry[], e: Omit<ActivityEntry, 'id'>, max = ACTIVITY_MAX): ActivityEntry[] {
  const id = list.reduce((m, x) => Math.max(m, x.id), 0) + 1;
  return [{ ...e, id }, ...list].slice(0, max);
}

/**
 * Filter by a query: space-separated terms, all must match (case-insensitive).
 * `status:5xx` / `status:404` match the status, `method:post` the method,
 * `env:staging` the environment, `error` failed sends; any other term matches
 * the name, URL, file or method.
 */
export function filterActivity(list: ActivityEntry[], query: string): ActivityEntry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return list;
  return list.filter((e) => terms.every((t) => {
    const [k, v] = t.includes(':') ? [t.slice(0, t.indexOf(':')), t.slice(t.indexOf(':') + 1)] : ['', t];
    if (k === 'status') {
      const s = String(e.status);
      return /^[1-5]xx$/.test(v) ? s.length === 3 && s[0] === v[0] : s === v;
    }
    if (k === 'method') return e.method.toLowerCase() === v;
    if (k === 'source') return (e.source ?? 'editor') === v;
    if (k === 'env') return (e.env ?? '').toLowerCase().includes(v);
    if (!k && t === 'error') return e.error || e.status >= 400 || e.status === 0;
    return [e.name, e.url, e.file, e.method].some((x) => x.toLowerCase().includes(t));
  }));
}

/** One-line description: "200 · 34 ms · 12:03:05". */
export function describeActivity(e: ActivityEntry, now = new Date()): string {
  const d = new Date(e.at);
  const sameDay = d.toDateString() === now.toDateString();
  const when = sameDay ? d.toLocaleTimeString() : d.toLocaleString();
  return `${e.source ? `[${e.source}] ` : ''}${e.status || 'ERR'} · ${Math.round(e.timeMs)} ms · ${when}`;
}

/** Validate entries read back from storage (untrusted shape). */
export function sanitizeActivity(raw: unknown): ActivityEntry[] {
  if (!Array.isArray(raw)) return [];
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return raw.filter((x) => x && typeof x === 'object' && typeof x.id === 'number' && typeof x.file === 'string').slice(0, ACTIVITY_MAX).map((x) => ({
    id: x.id, at: str(x.at), file: x.file, name: str(x.name), method: str(x.method), url: str(x.url),
    status: typeof x.status === 'number' ? x.status : 0, timeMs: typeof x.timeMs === 'number' ? x.timeMs : 0, error: x.error === true, env: typeof x.env === 'string' ? x.env : null,
    ...(x.source === 'runner' || x.source === 'load' || x.source === 'stream' ? { source: x.source } : {}),
  }));
}
