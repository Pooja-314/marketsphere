import { logger } from '../lib/logger.js';

export class UpstreamError extends Error { constructor(public status: number, message: string) { super(message); } }

/**
 * fetch with per-attempt timeout and bounded exponential backoff with jitter.
 * Only retries idempotent requests (GET, or calls carrying an Idempotency-Key) on network errors/429/5xx.
 */
export async function resilientFetch(url: string, init: RequestInit & { timeoutMs?: number; retries?: number } = {}) {
  const { timeoutMs = 5000, retries = 2, ...rest } = init;
  const headers = new Headers(rest.headers);
  const retryable = (rest.method ?? 'GET') === 'GET' || headers.has('idempotency-key');
  let lastErr: unknown;
  for (let attempt = 0; attempt <= (retryable ? retries : 0); attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...rest, headers, signal: ac.signal });
      if (res.status === 429 || res.status >= 500) throw new UpstreamError(res.status, `upstream ${res.status}`);
      return res;
    } catch (err) {
      lastErr = err;
      if (err instanceof UpstreamError && err.status < 500 && err.status !== 429) throw err;
      logger.warn({ url: new URL(url).pathname, attempt, err: (err as Error).message }, 'upstream call failed');
      if (attempt < retries && retryable) await new Promise((r) => setTimeout(r, Math.min(2000, 100 * 2 ** attempt) + Math.random() * 100));
    } finally { clearTimeout(timer); }
  }
  throw lastErr instanceof Error ? lastErr : new Error('upstream failure');
}
