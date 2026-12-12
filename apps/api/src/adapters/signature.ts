import { createHmac, timingSafeEqual } from 'node:crypto';

/** Stripe-style signature: header "t=<unix>,v1=<hex hmac_sha256(secret, `${t}.${rawBody}`)>" */
export function sign(secret: string, rawBody: string | Buffer, t = Math.floor(Date.now() / 1000)) {
  const mac = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex');
  return `t=${t},v1=${mac}`;
}

export function verify(secret: string, rawBody: Buffer, header: string | undefined, toleranceSec = 300): { ok: true } | { ok: false; reason: string } {
  if (!header) return { ok: false, reason: 'missing signature' };
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=', 2) as [string, string]));
  const t = Number(parts.t);
  if (!t || !parts.v1) return { ok: false, reason: 'malformed signature' };
  if (Math.abs(Date.now() / 1000 - t) > toleranceSec) return { ok: false, reason: 'timestamp outside tolerance (replay protection)' };
  const expected = Buffer.from(createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex'), 'hex');
  const given = Buffer.from(parts.v1, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'signature mismatch' };
  return { ok: true };
}
