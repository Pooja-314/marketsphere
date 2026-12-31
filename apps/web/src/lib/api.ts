'use client';
/** Typed fetch client. Access token lives in memory only; the refresh token is an httpOnly cookie handled by the
 *  Next.js BFF (/api/session/*), so XSS cannot steal a long-lived credential. */
// Main backend API (never the AI service: AI features go through the API's /ai/* routes). NEXT_PUBLIC_* values are
// inlined into the browser bundle at BUILD time, so changing the variable requires a rebuild. Validated in next.config.mjs.
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1').replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any, public requestId?: string) { super(message); }
}

let accessToken: string | null = null;
let refreshing: Promise<string | null> | null = null;
export const setAccessToken = (t: string | null) => { accessToken = t; };
export const getAccessToken = () => accessToken;

export async function refreshSession(): Promise<string | null> {
  refreshing ??= fetch('/api/session/refresh', { method: 'POST', credentials: 'same-origin' })
    .then(async (r) => (r.ok ? ((await r.json()).accessToken as string) : null))
    .catch(() => null)
    .then((t) => { accessToken = t; refreshing = null; return t; });
  return refreshing;
}

export const newIdempotencyKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Same content = same key, also after a lost connection or page reload, so sending it again cannot repeat it. */
export async function contentIdempotencyKey(...parts: (string | number)[]) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

type Opts = { method?: string; body?: unknown; idempotencyKey?: string; signal?: AbortSignal; form?: FormData; auth?: boolean };

export async function api<T = any>(path: string, opts: Opts = {}, retried = false): Promise<{ data: T; meta?: any }> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken && opts.auth !== false) headers.Authorization = `Bearer ${accessToken}`;
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { method: opts.method ?? (opts.body || opts.form ? 'POST' : 'GET'), headers, signal: opts.signal,
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach MarketSphere right now. Check your connection and try again.');
  }
  if (res.status === 401 && !retried && opts.auth !== false && (await refreshSession())) return api<T>(path, opts, true);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = json.error ?? {};
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? 'Something went wrong', e.details, e.requestId);
  }
  return json;
}

/** Server-Sent Events over fetch (POST + auth header), with AbortSignal cancellation. */
export async function* streamSSE(path: string, body: unknown, signal: AbortSignal): AsyncGenerator<{ event: string; data: any }> {
  const doFetch = () => fetch(`${API_URL}${path}`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) }, body: JSON.stringify(body) });
  let res = await doFetch();
  if (res.status === 401 && (await refreshSession())) res = await doFetch();
  if (!res.ok || !res.body) {
    const j = await res.json().catch(() => ({}));
    throw new ApiError(res.status, j.error?.code ?? 'AI_ERROR', j.error?.message ?? 'The assistant is unavailable right now.');
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /^event: (.*)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1];
      if (ev && data) yield { event: ev, data: JSON.parse(data) };
    }
  }
}
