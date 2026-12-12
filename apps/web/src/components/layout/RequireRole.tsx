'use client';
import { useEffect, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import type { Role } from '@marketsphere/shared';
import { useAuth } from '@/lib/auth';
import { Skeleton } from '@/components/ui';

/** UX guard only — every API call is authorised server-side regardless of what the UI shows. */
export function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user, ready } = useAuth();
  const router = useRouter();
  const path = usePathname();
  useEffect(() => {
    if (ready && !user) router.replace(`/login?next=${encodeURIComponent(path)}`);
  }, [ready, user, router, path]);
  if (!ready || !user) return <div className="mx-auto max-w-5xl space-y-4 p-8"><Skeleton className="h-10 w-64" /><Skeleton className="h-48 w-full" /></div>;
  if (!roles.includes(user.role)) return (
    <div className="mx-auto max-w-lg p-12 text-center"><h1 className="display text-2xl">This area isn&apos;t available for your account</h1>
      <p className="mt-2 text-sm text-charcoal-400">You&apos;re signed in as a {user.role.toLowerCase()}.</p></div>);
  return <>{children}</>;
}
