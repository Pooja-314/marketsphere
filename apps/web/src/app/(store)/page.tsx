'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, BadgeCheck, RotateCcw, ShieldCheck, Truck } from 'lucide-react';
import { api } from '@/lib/api';
import { Hero3D } from '@/components/store/Hero3D';
import { ProductCard, ProductCardSkeleton } from '@/components/store/ProductCard';
import { ErrorState, SectionTitle } from '@/components/ui';

export default function Home() {
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api('/categories').then((r) => r.data) });
  const featured = useQuery({ queryKey: ['products', 'featured'], queryFn: () => api('/products?pageSize=8&sort=rating').then((r) => r.data) });
  const recs = useQuery({ queryKey: ['recs', 'home'], queryFn: () => api('/recommendations?limit=4').then((r) => r.data) });
  return (
    <>
      <section className="emerald-surface relative overflow-hidden">
        <div className="mx-auto grid max-w-7xl items-center gap-6 px-6 pb-10 pt-14 md:grid-cols-[1fr_1.05fr] md:pb-6 md:pt-20">
          <div className="relative z-10 animate-fadeUp">
            <p className="eyebrow text-gold-300">The independent luxury marketplace</p>
            <h1 className="mt-4 font-display text-[44px] leading-[1.02] tracking-tight text-white md:text-[64px]">Objects made with <em className="text-gold-500 not-italic">intention</em>, sold with integrity.</h1>
            <p className="mt-6 max-w-lg text-[15px] leading-relaxed text-white/70">Discover verified ateliers and studios. Live inventory, reserved at checkout, shipped from our fulfilment centres in Bengaluru and New Jersey.</p>
            <div className="mt-9 flex flex-wrap gap-3">
              <Link href="/products" className="inline-flex items-center gap-2 rounded-xl bg-gold-500 px-6 py-3.5 text-sm font-bold text-emerald-950 shadow-gold transition hover:bg-gold-300">Explore the collection <ArrowRight className="h-4 w-4" /></Link>
              <Link href="/account" className="inline-flex items-center gap-2 rounded-xl border border-white/20 px-6 py-3.5 text-sm font-semibold text-white hover:bg-white/10">Sell on MarketSphere</Link>
            </div>
            <dl className="mt-12 grid max-w-md grid-cols-3 gap-6 border-t border-white/10 pt-6 text-white">
              {[['Verified', 'sellers only'], ['30-day', 'returns'], ['Live', 'stock levels']].map(([a, b]) => <div key={a}><dt className="font-display text-2xl text-gold-300">{a}</dt><dd className="text-xs text-white/50">{b}</dd></div>)}
            </dl>
          </div>
          <Hero3D />
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-6 pt-14">
        <SectionTitle eyebrow="Browse" title="Shop by category" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {cats.isLoading && Array.from({ length: 8 }).map((_, i) => <div key={i} className="skeleton h-24" />)}
          {cats.data?.map((c: any) => (
            <Link key={c.id} href={`/products?category=${c.slug}`} className="group card flex items-center justify-between px-5 py-5 transition hover:-translate-y-0.5 hover:shadow-lift">
              <div><p className="font-semibold text-charcoal-700 group-hover:text-emerald-800">{c.name}</p><p className="text-xs text-charcoal-400">{c.product_count} pieces</p></div>
              <ArrowRight className="h-4 w-4 text-gold-600 transition group-hover:translate-x-1" />
            </Link>))}
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-6 pt-16">
        <SectionTitle eyebrow="Curated" title="Highest rated this season" action={<Link href="/products" className="text-sm font-semibold text-emerald-800">View all →</Link>} />
        {featured.isError ? <ErrorState error={featured.error} retry={() => featured.refetch()} /> : (
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4 md:gap-6">
            {featured.isPending ? Array.from({ length: 8 }).map((_, i) => <ProductCardSkeleton key={i} />) : featured.data?.map((p: any) => <ProductCard key={p.id} p={p} />)}
          </div>)}
      </section>

      {recs.data?.items?.length > 0 && (
        <section className="mx-auto max-w-7xl px-6 pt-16">
          <SectionTitle eyebrow={recs.data.fallback ? 'Trending' : 'For you'} title={recs.data.fallback ? 'Popular right now' : 'Picked for you'} />
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4 md:gap-6">{recs.data.items.map((p: any) => <ProductCard key={p.id} p={p} />)}</div>
          <p className="mt-3 text-xs text-charcoal-400">Recommendations explain why each item is shown. {recs.data.fallback && 'Personalisation unavailable — showing popular items.'}</p>
        </section>)}

      <section className="mx-auto mt-20 max-w-7xl px-6">
        <div className="grid gap-4 md:grid-cols-4">
          {[[ShieldCheck, 'Protected checkout', 'Stock is reserved atomically at checkout.'], [Truck, 'Tracked delivery', 'Every parcel tracked end-to-end.'], [RotateCcw, '30-day returns', 'Start a return from your order in seconds.'], [BadgeCheck, 'Verified sellers', 'Every seller passes document review.']].map(([Icon, t, d]: any) => (
            <div key={t} className="card p-6"><Icon className="h-6 w-6 text-gold-600" /><p className="mt-4 font-semibold text-emerald-900">{t}</p><p className="mt-1 text-sm text-charcoal-400">{d}</p></div>))}
        </div>
      </section>
    </>);
}
