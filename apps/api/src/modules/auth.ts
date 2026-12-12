import { Router } from 'express';
import { registerSchema, loginSchema, refreshSchema, forgotPasswordSchema, resetPasswordSchema } from '@marketsphere/shared';
import { pool, query, tx } from '../lib/db.js';
import { ah, ok } from '../lib/http.js';
import { AppError, conflict, unauthorized } from '../lib/errors.js';
import { hashPassword, verifyPassword, randomToken, sha256 } from '../lib/password.js';
import { signAccess, issueRefresh, rotateRefresh, revokeAccess } from '../lib/tokens.js';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { audit } from '../lib/audit.js';
import { notify } from '../lib/outbox.js';
import { config } from '../config.js';

export const authRouter = Router();
const authLimiter = rateLimit({ name: 'auth', windowSec: 60, max: 10, key: (req) => `${req.ip}:${String(req.body?.email ?? '').toLowerCase()}` });
const DUMMY_HASH = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==';

const publicUser = (u: any) => ({ id: u.id, email: u.email, fullName: u.full_name, role: u.role, sellerId: u.seller_id ?? null });

authRouter.post('/register', authLimiter, validate(registerSchema), ah(async (req, res) => {
  const { email, password, fullName } = req.body;
  const hash = await hashPassword(password);
  const out = await tx(async (c) => {
    const exists = await query(`SELECT 1 FROM users WHERE email = $1 AND deleted_at IS NULL`, [email], c);
    if (exists.rowCount) throw conflict('EMAIL_TAKEN', 'An account with this email already exists');
    const u = await query(`INSERT INTO users(email, password_hash, full_name, role) VALUES ($1,$2,$3,'CUSTOMER') RETURNING *`, [email, hash, fullName], c);
    const user = u.rows[0];
    const rt = await issueRefresh(c, user.id, undefined, req.header('user-agent'));
    await audit(c, req, 'auth.register', 'user', user.id);
    return { user, refreshToken: rt.token };
  });
  ok(res, { user: publicUser(out.user), accessToken: signAccess({ id: out.user.id, role: 'CUSTOMER', sellerId: null }), refreshToken: out.refreshToken }, 201);
}));

authRouter.post('/login', authLimiter, validate(loginSchema), ah(async (req, res) => {
  const { email, password } = req.body;
  const r = await query(`SELECT u.*, s.id AS seller_id FROM users u LEFT JOIN sellers s ON s.user_id = u.id WHERE u.email = $1 AND u.deleted_at IS NULL`, [email]);
  const user = r.rows[0];
  // Constant-ish work whether or not the user exists (no account enumeration via timing).
  const valid = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (user?.locked_until && new Date(user.locked_until) > new Date()) throw new AppError(423, 'ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.');
  if (!user || !valid) {
    if (user) {
      await query(`UPDATE users SET failed_logins = failed_logins + 1,
        locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END WHERE id = $1`, [user.id]);
      await audit(pool, req, 'auth.login_failed', 'user', user.id);
    }
    throw unauthorized('Invalid email or password');
  }
  if (user.status !== 'ACTIVE') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended');
  await query(`UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1`, [user.id]);
  const rt = await issueRefresh(pool, user.id, undefined, req.header('user-agent'));
  ok(res, { user: publicUser(user), accessToken: signAccess({ id: user.id, role: user.role, sellerId: user.seller_id }), refreshToken: rt.token });
}));

authRouter.post('/refresh', rateLimit({ name: 'refresh', windowSec: 60, max: 30 }), validate(refreshSchema), ah(async (req, res) => {
  ok(res, await rotateRefresh(req.body.refreshToken, req.header('user-agent')));
}));

authRouter.post('/logout', authenticate, ah(async (req, res) => {
  await revokeAccess(req.user!.jti, req.user!.exp);
  const rt = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : null;
  if (rt) await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND user_id = $2 AND revoked_at IS NULL`, [sha256(rt), req.user!.id]);
  if (req.body?.allDevices === true) await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [req.user!.id]);
  ok(res, { loggedOut: true });
}));

authRouter.get('/me', authenticate, ah(async (req, res) => {
  const r = await query(`SELECT u.*, s.id AS seller_id FROM users u LEFT JOIN sellers s ON s.user_id = u.id WHERE u.id = $1`, [req.user!.id]);
  if (!r.rows[0]) throw unauthorized();
  ok(res, publicUser(r.rows[0]));
}));

// Always 202 so the endpoint cannot be used to discover registered emails.
authRouter.post('/forgot-password', authLimiter, validate(forgotPasswordSchema), ah(async (req, res) => {
  const r = await query(`SELECT id FROM users WHERE email = $1 AND deleted_at IS NULL AND status = 'ACTIVE'`, [req.body.email]);
  if (r.rows[0]) {
    const token = randomToken(32);
    await tx(async (c) => {
      await query(`INSERT INTO password_reset_tokens(user_id, token_hash, expires_at) VALUES ($1,$2, now() + interval '30 minutes')`, [r.rows[0].id, sha256(token)], c);
      await notify(c, r.rows[0].id, 'password_reset', 'Reset your MarketSphere password',
        `Use this link within 30 minutes: ${config.APP_BASE_URL}/reset-password?token=${token}`, `pwreset:${sha256(token)}`);
    });
  }
  ok(res, { accepted: true }, 202);
}));

authRouter.post('/reset-password', authLimiter, validate(resetPasswordSchema), ah(async (req, res) => {
  const hash = await hashPassword(req.body.password);
  await tx(async (c) => {
    const t = await query(`SELECT * FROM password_reset_tokens WHERE token_hash = $1 FOR UPDATE`, [sha256(req.body.token)], c);
    const row = t.rows[0];
    if (!row || row.used_at || new Date(row.expires_at) < new Date()) throw new AppError(400, 'INVALID_RESET_TOKEN', 'Reset link is invalid or has expired');
    await query(`UPDATE password_reset_tokens SET used_at = now() WHERE id = $1`, [row.id], c);
    await query(`UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1`, [row.user_id, hash], c);
    await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [row.user_id], c); // sign out everywhere
    await audit(c, req, 'auth.password_reset', 'user', row.user_id);
  });
  ok(res, { reset: true });
}));
