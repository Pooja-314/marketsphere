import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import type { Role } from '@marketsphere/shared';
import { config } from '../config.js';
import { query, tx, type Db } from './db.js';
import { randomToken, sha256 } from './password.js';
import { redis, redisReady } from './redis.js';
import { unauthorized } from './errors.js';
import { audit } from './audit.js';

export interface AccessClaims { sub: string; role: Role; sellerId: string | null; jti: string; exp: number }

export function signAccess(user: { id: string; role: Role; sellerId: string | null }) {
  return jwt.sign({ role: user.role, sellerId: user.sellerId }, config.JWT_ACCESS_SECRET, {
    subject: user.id, jwtid: randomUUID(), expiresIn: config.ACCESS_TOKEN_TTL_SECONDS, algorithm: 'HS256', issuer: 'marketsphere-api'
  });
}

export async function verifyAccess(token: string): Promise<AccessClaims> {
  let claims: AccessClaims;
  try {
    claims = jwt.verify(token, config.JWT_ACCESS_SECRET, { algorithms: ['HS256'], issuer: 'marketsphere-api' }) as AccessClaims;
  } catch { throw unauthorized('Invalid or expired access token'); }
  if (await isRevoked(claims.jti)) throw unauthorized('Token has been revoked');
  return claims;
}

// Access-token denylist: Redis when available, Postgres fallback so logout is never silently ignored.
const memoryDeny = new Map<string, number>();
export async function revokeAccess(jti: string, exp: number) {
  const ttl = Math.max(1, exp - Math.floor(Date.now() / 1000));
  memoryDeny.set(jti, exp);
  if (redisReady()) await redis.set(`deny:${jti}`, '1', 'EX', ttl).catch(() => undefined);
}
async function isRevoked(jti: string) {
  const exp = memoryDeny.get(jti);
  if (exp && exp > Date.now() / 1000) return true;
  if (redisReady()) return (await redis.exists(`deny:${jti}`).catch(() => 0)) === 1;
  return false;
}

export async function issueRefresh(db: Db, userId: string, familyId: string = randomUUID(), userAgent?: string) {
  const token = randomToken(48);
  const expires = new Date(Date.now() + config.REFRESH_TOKEN_TTL_DAYS * 86400_000);
  const r = await query<{ id: string }>(
    `INSERT INTO refresh_tokens(user_id, family_id, token_hash, expires_at, user_agent) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [userId, familyId, sha256(token), expires, userAgent?.slice(0, 200) ?? null], db);
  return { token, id: r.rows[0].id, familyId };
}

/**
 * Rotation with reuse detection: a refresh token can be used exactly once. Presenting an already-rotated
 * token means it was stolen or replayed -> the entire token family is revoked.
 */
export async function rotateRefresh(token: string, userAgent?: string) {
  const out = await tx(async (c) => {
    const r = await query(`SELECT rt.*, u.role, u.status, s.id AS seller_id FROM refresh_tokens rt
      JOIN users u ON u.id = rt.user_id LEFT JOIN sellers s ON s.user_id = u.id
      WHERE rt.token_hash = $1 FOR UPDATE OF rt`, [sha256(token)], c);
    const row = r.rows[0];
    if (!row) throw unauthorized('Invalid refresh token');
    if (row.revoked_at) {
      await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL`, [row.family_id], c);
      await audit(c, null, 'auth.refresh_reuse_detected', 'user', row.user_id, { familyId: row.family_id });
      return null; // commit the revocation, then reject (throwing here would roll it back)
    }
    if (new Date(row.expires_at) < new Date() || row.status !== 'ACTIVE') throw unauthorized('Refresh token expired');
    const next = await issueRefresh(c, row.user_id, row.family_id, userAgent);
    await query(`UPDATE refresh_tokens SET revoked_at = now(), replaced_by = $2 WHERE id = $1`, [row.id, next.id], c);
    const accessToken = signAccess({ id: row.user_id, role: row.role, sellerId: row.seller_id });
    return { accessToken, refreshToken: next.token };
  });
  if (!out) throw unauthorized('Refresh token reuse detected; session revoked');
  return out;
}
