'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Role } from '@marketsphere/shared';
import { ApiError, getAccessToken, refreshSession, setAccessToken } from './api';

export interface SessionUser { id: string; email: string; fullName: string; role: Role; sellerId: string | null }
interface AuthCtx { user: SessionUser | null; ready: boolean; login(email: string, password: string): Promise<SessionUser>; register(fullName: string, email: string, password: string): Promise<SessionUser>; logout(): Promise<void>; reload(): Promise<void> }
const Ctx = createContext<AuthCtx | null>(null);

async function session(path: string, body?: unknown) {
  const r = await fetch(`/api/session/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(getAccessToken() ? { Authorization: `Bearer ${getAccessToken()}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, j.error?.code ?? 'ERROR', j.error?.message ?? 'Request failed', j.error?.details);
  return j;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);
  const qc = useQueryClient();
  const reload = useCallback(async () => {
    const t = await refreshSession();
    if (!t) { setUser(null); return; }
    const r = await fetch(`/api/session/me`, { headers: { Authorization: `Bearer ${t}` } });
    setUser(r.ok ? (await r.json()).user : null);
  }, []);
  useEffect(() => { reload().finally(() => setReady(true)); }, [reload]);
  const value = useMemo<AuthCtx>(() => ({
    user, ready, reload,
    async login(email, password) { const j = await session('login', { email, password }); setAccessToken(j.accessToken); setUser(j.user); qc.clear(); return j.user; },
    async register(fullName, email, password) { const j = await session('register', { fullName, email, password }); setAccessToken(j.accessToken); setUser(j.user); qc.clear(); return j.user; },
    async logout() { await session('logout').catch(() => undefined); setAccessToken(null); setUser(null); qc.clear(); }
  }), [user, ready, reload, qc]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export function useAuth() { const c = useContext(Ctx); if (!c) throw new Error('useAuth outside AuthProvider'); return c; }
export const homeFor = (role: Role) => ({ CUSTOMER: '/', SELLER: '/seller', WAREHOUSE: '/warehouse', SUPPORT: '/support', ADMIN: '/admin' })[role];
