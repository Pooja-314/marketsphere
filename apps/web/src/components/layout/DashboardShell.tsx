'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import clsx from 'clsx';
import type { Role } from '@marketsphere/shared';
import { BarChart3, Boxes, ClipboardList, Coins, FileText, Gauge, Headphones, LifeBuoy, LogOut, Menu, Package, PackageCheck, ScrollText, Settings2, ShieldCheck, Sparkles, Store, Truck, Users, X } from 'lucide-react';
import { Logo } from './Logo';
import { RequireRole } from './RequireRole';
import { useAuth } from '@/lib/auth';

const NAV: Record<string, { href: string; label: string; icon: any }[]> = {
  SELLER: [{ href: '/seller', label: 'Overview', icon: Gauge }, { href: '/seller/products', label: 'Products', icon: Package }, { href: '/seller/inventory', label: 'Inventory', icon: Boxes },
    { href: '/seller/orders', label: 'Orders', icon: ClipboardList }, { href: '/seller/settlements', label: 'Settlements', icon: Coins }],
  WAREHOUSE: [{ href: '/warehouse', label: 'Command centre', icon: Gauge }, { href: '/warehouse/fulfilment', label: 'Fulfilment', icon: PackageCheck }, { href: '/warehouse/inventory', label: 'Inventory', icon: Boxes }],
  SUPPORT: [{ href: '/support', label: 'Overview', icon: Gauge }, { href: '/support/returns', label: 'Returns & refunds', icon: Truck }, { href: '/support/customers', label: 'Customers', icon: Users },
    { href: '/support/tickets', label: 'Tickets & disputes', icon: LifeBuoy }, { href: '/support/ai', label: 'AI copilot', icon: Sparkles }],
  ADMIN: [{ href: '/admin', label: 'Marketplace', icon: BarChart3 }, { href: '/admin/sellers', label: 'Sellers', icon: Store }, { href: '/admin/products', label: 'Moderation', icon: ShieldCheck },
    { href: '/admin/orders', label: 'Orders', icon: ClipboardList }, { href: '/admin/users', label: 'Users', icon: Users }, { href: '/admin/settlements', label: 'Settlements', icon: Coins },
    { href: '/admin/ops', label: 'Operations', icon: Settings2 }, { href: '/admin/audit', label: 'Audit log', icon: ScrollText }]
};

export function DashboardShell({ role, title, subtitle, actions, children }: { role: Role | Role[]; title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  const roles = Array.isArray(role) ? role : [role];
  const { user, logout } = useAuth();
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const nav = NAV[user?.role ?? roles[0]] ?? [];
  const Side = (
    <aside className="emerald-surface flex h-full w-[264px] flex-col px-4 py-5 text-white">
      <div className="px-2"><Logo light href={nav[0]?.href ?? '/'} /></div>
      <p className="eyebrow mt-8 px-3 text-gold-300/80">{(user?.role ?? roles[0]).toLowerCase()} workspace</p>
      <nav className="mt-3 flex flex-1 flex-col gap-1" aria-label="Dashboard">
        {nav.map((n) => {
          const active = path === n.href || (n.href !== nav[0].href && path.startsWith(n.href));
          return <Link key={n.href} href={n.href} onClick={() => setOpen(false)} aria-current={active ? 'page' : undefined}
            className={clsx('group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition', active ? 'bg-white/[.12] text-white shadow-[inset_0_0_0_1px_rgba(214,181,109,.35)]' : 'text-white/70 hover:bg-white/[.06] hover:text-white')}>
            <n.icon className={clsx('h-[18px] w-[18px]', active ? 'text-gold-500' : 'text-white/50 group-hover:text-gold-300')} />{n.label}</Link>;
        })}
      </nav>
      <div className="mt-4 rounded-xl bg-white/[.06] p-3">
        <p className="truncate text-sm font-semibold">{user?.fullName}</p><p className="truncate text-xs text-white/50">{user?.email}</p>
        <div className="mt-3 flex gap-2">
          <Link href="/" className="flex-1 rounded-lg bg-white/10 px-2 py-1.5 text-center text-xs font-semibold hover:bg-white/15">Storefront</Link>
          <button onClick={() => logout().then(() => router.push('/login'))} className="rounded-lg bg-white/10 px-2 py-1.5 hover:bg-white/15" aria-label="Sign out"><LogOut className="h-3.5 w-3.5" /></button>
        </div>
      </div>
    </aside>);
  return (
    <RequireRole roles={roles}>
      <div className="flex min-h-screen bg-ivory">
        <div className="sticky top-0 hidden h-screen lg:block">{Side}</div>
        {open && <div className="fixed inset-0 z-50 flex lg:hidden"><div className="h-full">{Side}</div><button aria-label="Close menu" className="flex-1 bg-black/40" onClick={() => setOpen(false)} /></div>}
        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-black/5 bg-ivory/85 px-4 py-4 backdrop-blur-xl md:px-8">
            <button className="grid h-10 w-10 place-items-center rounded-xl bg-white shadow-soft lg:hidden" aria-label="Open menu" onClick={() => setOpen(true)}><Menu className="h-5 w-5" /></button>
            <div className="min-w-0 flex-1"><h1 className="display truncate text-[26px] leading-tight">{title}</h1>{subtitle && <p className="truncate text-sm text-charcoal-400">{subtitle}</p>}</div>
            {actions}
          </header>
          <div className="px-4 py-6 md:px-8 md:py-8 animate-fadeUp">{children}</div>
        </div>
      </div>
    </RequireRole>);
}
export const Icons = { FileText, Headphones, X };
