import type { RequestHandler } from 'express';
import { can, type Permission, type Role } from '@marketsphere/shared';
import { verifyAccess } from '../lib/tokens.js';
import { forbidden, unauthorized } from '../lib/errors.js';

async function attach(req: Parameters<RequestHandler>[0]) {
  const h = req.header('authorization');
  if (!h?.startsWith('Bearer ')) return false;
  const token = h.slice(7);
  const c = await verifyAccess(token);
  req.user = { id: c.sub, role: c.role, sellerId: c.sellerId, jti: c.jti, exp: c.exp, token };
  return true;
}

export const authenticate: RequestHandler = (req, _res, next) => {
  attach(req).then((ok) => next(ok ? undefined : unauthorized())).catch(next);
};
export const optionalAuth: RequestHandler = (req, _res, next) => {
  attach(req).then(() => next()).catch(() => next());
};
/** Role-based permission check. Resource ownership is checked in each service. */
export const requirePermission = (...perms: Permission[]): RequestHandler => (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if (!perms.some((p) => can(req.user!.role as Role, p))) return next(forbidden());
  next();
};
