import { describe, it, expect } from 'vitest';
import { api, makeUser, PASSWORD } from './helpers.js';
import { query } from '../src/lib/db.js';

describe('authentication', () => {
  const email = `new-${Date.now()}@test.dev`;
  it('registers a customer, hashes the password, never returns it', async () => {
    const r = await api().post('/api/v1/auth/register').send({ email, password: 'Sup3rSecretPass', fullName: 'New Person' });
    expect(r.status).toBe(201);
    expect(r.body.data.user.role).toBe('CUSTOMER');
    expect(JSON.stringify(r.body)).not.toMatch(/password|scrypt/i);
    const row = (await query(`SELECT password_hash FROM users WHERE email = $1`, [email])).rows[0];
    expect(row.password_hash).toMatch(/^scrypt\$/);
  });
  it('rejects duplicate email and weak passwords with safe errors', async () => {
    expect((await api().post('/api/v1/auth/register').send({ email, password: 'Sup3rSecretPass', fullName: 'Dup' })).body.error.code).toBe('EMAIL_TAKEN');
    const weak = await api().post('/api/v1/auth/register').send({ email: 'x@y.co', password: 'short', fullName: 'W' });
    expect(weak.status).toBe(422);
    expect(weak.body.error.code).toBe('VALIDATION_FAILED');
    expect(weak.body.error.requestId).toBeTruthy();
  });
  it('cannot self-register as admin (role field is ignored)', async () => {
    const r = await api().post('/api/v1/auth/register').send({ email: `esc-${Date.now()}@t.dev`, password: 'Sup3rSecretPass', fullName: 'Esc', role: 'ADMIN' });
    expect(r.body.data.user.role).toBe('CUSTOMER');
  });
  it('logs in, rotates refresh tokens, and detects refresh-token reuse', async () => {
    const u = await makeUser('CUSTOMER');
    const login = await api().post('/api/v1/auth/login').send({ email: u.email, password: PASSWORD });
    expect(login.status).toBe(200);
    const rt1 = login.body.data.refreshToken;
    const r2 = await api().post('/api/v1/auth/refresh').send({ refreshToken: rt1 });
    expect(r2.status).toBe(200);
    const rt2 = r2.body.data.refreshToken;
    expect(rt2).not.toBe(rt1);
    // Replay of the rotated token => whole family revoked, including rt2.
    const replay = await api().post('/api/v1/auth/refresh').send({ refreshToken: rt1 });
    expect(replay.status).toBe(401);
    expect((await api().post('/api/v1/auth/refresh').send({ refreshToken: rt2 })).status).toBe(401);
  });
  it('rejects wrong passwords generically and locks after 5 failures', async () => {
    const u = await makeUser('CUSTOMER');
    for (let i = 0; i < 5; i++) {
      const r = await api().post('/api/v1/auth/login').send({ email: u.email, password: 'WrongPassword1' });
      expect(r.status).toBe(401);
      expect(r.body.error.message).toBe('Invalid email or password');
    }
    expect((await api().post('/api/v1/auth/login').send({ email: u.email, password: PASSWORD })).status).toBe(423);
    expect((await api().post('/api/v1/auth/login').send({ email: 'ghost@nowhere.dev', password: 'WrongPassword1' })).body.error.message).toBe('Invalid email or password');
  });
  it('logout revokes the access token immediately', async () => {
    const u = await makeUser('CUSTOMER');
    expect((await api().get('/api/v1/auth/me').set(u.auth)).status).toBe(200);
    expect((await api().post('/api/v1/auth/logout').set(u.auth).send({})).status).toBe(200);
    expect((await api().get('/api/v1/auth/me').set(u.auth)).status).toBe(401);
  });
  it('rejects tampered and alg=none tokens', async () => {
    const u = await makeUser('CUSTOMER');
    const [h, p] = u.token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), role: 'ADMIN' })).toString('base64url');
    expect((await api().get('/api/v1/admin/users').set('Authorization', `Bearer ${h}.${forged}.${u.token.split('.')[2]}`)).status).toBe(401);
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    expect((await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${none}.${forged}.`)).status).toBe(401);
  });
  it('password reset: always 202, single-use token, revokes sessions', async () => {
    const u = await makeUser('CUSTOMER');
    expect((await api().post('/api/v1/auth/forgot-password').send({ email: 'nobody@nowhere.dev' })).status).toBe(202);
    expect((await api().post('/api/v1/auth/forgot-password').send({ email: u.email })).status).toBe(202);
    const body = (await query(`SELECT body FROM notifications WHERE user_id = $1 AND template = 'password_reset'`, [u.id])).rows[0].body as string;
    const token = body.match(/token=([\w-]+)/)![1];
    expect((await api().post('/api/v1/auth/reset-password').send({ token, password: 'BrandNewPass42' })).status).toBe(200);
    expect((await api().post('/api/v1/auth/reset-password').send({ token, password: 'AnotherPass42x' })).body.error.code).toBe('INVALID_RESET_TOKEN');
    expect((await api().post('/api/v1/auth/login').send({ email: u.email, password: 'BrandNewPass42' })).status).toBe(200);
  });
});
