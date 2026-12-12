import type { Request } from 'express';
import { badRequest } from '../lib/errors.js';
/** Require a client-supplied Idempotency-Key for non-idempotent money/stock operations. */
export function idempotencyKey(req: Request) {
  const k = req.header('idempotency-key');
  if (!k || !/^[\w:-]{8,100}$/.test(k)) throw badRequest('Idempotency-Key header (8-100 chars [A-Za-z0-9_:-]) is required');
  return k;
}
