'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Search, ShoppingBag, User, LogOut, LayoutDashboard, Menu, X } from 'lucide-react';
import { Logo } from './Logo';
import { useAuth, homeFor } from '@/lib/auth';
import { api } from '@/lib/api';
import { AssistantLauncher } from '@/components/store/Assistant';

export function StoreShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const cart = useQuery({ queryKey: ['cart'], queryFn: () => api('/cart').then((r) => r.data), enabled: user?.role === 'CUSTOMER' });
  const count = cart.data?.itemCount ?? 0;
  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2">Skip to content</a>
      <div className="bg-emerald-950 py-2 text-center text-[12px] font-medium tracking-wide text-gold-300">Free shipping on orders over $50 · 30-day returns · Sandbox payments — no real charges</div>
      <header className="sticky top-0 z-40 border-b border-black/5 bg-ivory/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center gap-4 px-4 py-3.5 md:px-6">
          <Logo />
          <form role="search" className="relative ml-auto hidden max-w-md flex-1 md:block" onSubmit={(e) => { e.preventDefault(); router.push(`/products?q=${encodeURIComponent(q)}`); }}>
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-charcoal-400" aria-hidden />
            <input aria-label="Search products" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search watches, linen, headphones…" className="input rounded-full pl-10" />
          </form>
          <nav className="ml-auto flex items-center gap-1 md:ml-2" aria-label="Account">
            <Link href="/products" className="hidden rounded-full px-3 py-2 text-sm font-semibold text-charcoal-700 hover:bg-white md:inline">Shop</Link>
            {user && user.role !== 'CUSTOMER' && <Link href={homeFor(user.role)} className="hidden items-center gap-1.5 rounded-full px-3 py-2 text-sm font-semibold text-emerald-800 hover:bg-white md:inline-flex"><LayoutDashboard className="h-4 w-4" />Dashboard</Link>}
            {user ? (<>
              {user.role === 'CUSTOMER' && <Link href="/orders" className="hidden rounded-full px-3 py-2 text-sm font-semibold text-charcoal-700 hover:bg-white md:inline">Orders</Link>}
              <Link href="/account" aria-label="Account" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white"><User className="h-5 w-5" /></Link>
              <button onClick={() => logout().then(() => router.push('/'))} aria-label="Sign out" className="hidden h-10 w-10 place-items-center rounded-full hover:bg-white md:grid"><LogOut className="h-[18px] w-[18px]" /></button>
            </>) : <Link href="/login" className="whitespace-nowrap rounded-full px-4 py-2 text-sm font-semibold text-emerald-800 hover:bg-white">Sign in</Link>}
            <Link href="/cart" aria-label={`Cart, ${count} items`} className="relative grid h-10 w-10 place-items-center rounded-full bg-emerald-800 text-white shadow-soft transition hover:bg-emerald-900">
              <ShoppingBag className="h-[18px] w-[18px]" />
              {count > 0 && <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-gold-500 px-1 text-[10px] font-bold text-emerald-950">{count}</span>}
            </Link>
            <button className="grid h-10 w-10 place-items-center rounded-full md:hidden" aria-label="Menu" onClick={() => setOpen(!open)}>{open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}</button>
          </nav>
        </div>
        {open && <div className="border-t border-black/5 px-4 pb-4 md:hidden">
          <form role="search" className="my-3" onSubmit={(e) => { e.preventDefault(); setOpen(false); router.push(`/products?q=${encodeURIComponent(q)}`); }}><input aria-label="Search products" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search products" className="input rounded-full" /></form>
          <div className="flex flex-col gap-1 text-sm font-semibold">{[['/products', 'Shop'], ['/orders', 'Orders'], ['/account', 'Account']].map(([h, l]) => <Link key={h} href={h} onClick={() => setOpen(false)} className="rounded-lg px-3 py-2 hover:bg-white">{l}</Link>)}</div>
        </div>}
      </header>
      <main id="main" className="flex-1">{children}</main>
      <footer className="mt-20 emerald-surface text-white/80">
        <div className="mx-auto grid max-w-7xl gap-10 px-6 py-14 md:grid-cols-4">
          <div className="md:col-span-2"><Logo light /><p className="mt-4 max-w-sm text-sm leading-relaxed text-white/60">A curated multi-vendor marketplace. Independent makers, verified sellers and concurrency-safe inventory.</p></div>
          <div><p className="eyebrow mb-3 text-gold-300">Shop</p><ul className="space-y-2 text-sm"><li><Link href="/products?category=accessories">Watches & Accessories</Link></li><li><Link href="/products?category=home-living">Home & Living</Link></li><li><Link href="/products?category=electronics">Electronics</Link></li></ul></div>
          <div><p className="eyebrow mb-3 text-gold-300">Help</p><ul className="space-y-2 text-sm"><li><Link href="/account">Become a seller</Link></li><li><Link href="/orders">Track an order</Link></li><li><Link href="/orders">Returns</Link></li></ul></div>
        </div>
        <div className="gold-rule opacity-40" /><p className="py-5 text-center text-xs text-white/40">© {new Date().getFullYear()} MarketSphere · Educational project · Payments and shipping run on sandbox adapters</p>
      </footer>
      {user?.role === 'CUSTOMER' && <AssistantLauncher />}
    </div>);
}
