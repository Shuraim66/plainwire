/** Execute a BuiltRequest with Node's built-in fetch. User-initiated only. */
import { BuiltRequest } from './build';

export interface ResponseData {
  ok: boolean;
  status: number;
  statusText: string;
  timeMs: number;
  sizeBytes: number;
  headers: [string, string][];
  contentType: string;
  body: string;
  /** Body was binary and is not shown as text. */
  binary: boolean;
  truncated: boolean;
  error?: string;
}

export type Sender = (req: BuiltRequest, opts?: { timeoutMs?: number; signal?: AbortSignal }) => Promise<ResponseData>;

const MAX_TEXT = 5 * 1024 * 1024;

function isTextual(ct: string): boolean {
  if (!ct) return true;
  return /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|graphql|ld\+json|problem\+json|[a-z.+-]*\+(json|xml)))|image\/svg\+xml/i.test(ct);
}

export const sendRequest: Sender = async (req, opts = {}) => {
  const started = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`Timed out after ${opts.timeoutMs ?? 30000} ms`)), opts.timeoutMs ?? 30000);
  opts.signal?.addEventListener('abort', () => ctrl.abort(new Error('Cancelled')));
  try {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      redirect: 'follow',
      signal: ctrl.signal,
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const timeMs = Math.round(performance.now() - started);
    const headers: [string, string][] = [];
    res.headers.forEach((v, k) => headers.push([k, v]));
    const ct = res.headers.get('content-type') ?? '';
    const textual = isTextual(ct);
    const truncated = textual && buf.length > MAX_TEXT;
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      timeMs,
      sizeBytes: buf.length,
      headers,
      contentType: ct,
      body: textual ? buf.subarray(0, MAX_TEXT).toString('utf8') : '',
      binary: !textual,
      truncated,
    };
  } catch (e) {
    const err = e as Error & { cause?: Error };
    const reason = ctrl.signal.aborted && ctrl.signal.reason instanceof Error ? ctrl.signal.reason.message : err.cause?.message ?? err.message;
    return {
      ok: false,
      status: 0,
      statusText: 'Error',
      timeMs: Math.round(performance.now() - started),
      sizeBytes: 0,
      headers: [],
      contentType: '',
      body: '',
      binary: false,
      truncated: false,
      error: reason,
    };
  } finally {
    clearTimeout(timer);
  }
};
