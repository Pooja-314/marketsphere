import { NextResponse, type NextRequest } from 'next/server';
// Server-only: talks to the API over the internal network and owns the httpOnly refresh cookie.
export const INTERNAL_API = (process.env.API_INTERNAL_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1').replace(/\/+$/, '');
export const COOKIE = 'ms_rt';
const cookieOpts = { httpOnly: true, sameSite: 'strict' as const, secure: process.env.NODE_ENV === 'production', path: '/api/session', maxAge: 14 * 86400 };

export async function upstream(path: string, init: RequestInit & { forwardFor?: NextRequest } = {}) {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  const ip = init.forwardFor?.headers.get('x-forwarded-for');
  if (ip) headers.set('X-Forwarded-For', ip);
  const r = await fetch(`${INTERNAL_API}${path}`, { ...init, headers, cache: 'no-store' });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
export function withSession(body: unknown, refreshToken: string | null, status = 200) {
  const res = NextResponse.json(body, { status });
  if (refreshToken) res.cookies.set(COOKIE, refreshToken, cookieOpts); else res.cookies.set(COOKIE, '', { ...cookieOpts, maxAge: 0 });
  return res;
}
