'use client';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, Minus, Plus, ShieldCheck, Star, Truck } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { money, date } from '@/lib/format';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/ui/toast';
import { Badge, Button, ErrorState, Skeleton } from '@/components/ui';
import { ProductCard } from '@/components/store/ProductCard';

export default function ProductPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth(); const router = useRouter(); const toast = useToast(); const qc = useQueryClient();
  const p = useQuery({ queryKey: ['product', id], queryFn: () => api(`/products/${id}`).then((r) => r.data) });
  const reviews = useQuery({ queryKey: ['reviews', id], queryFn: () => api(`/products/${id}/reviews`).then((r) => r.data) });
  const recs = useQuery({ queryKey: ['recs', id], queryFn: () => api(`/recommendations?productId=${id}&limit=4`).then((r) => r.data) });
  const [variantId, setVariant] = useState<string>(); const [qty, setQty] = useState(1);
  useEffect(() => { if (p.data && !variantId) setVariant(p.data.variants.find((v: any) => v.available > 0)?.id ?? p.data.variants[0]?.id); }, [p.data, variantId]);
  const v = p.data?.variants.find((x: any) => x.id === variantId);
  const add = useMutation({
    mutationFn: () => api('/cart/items', { body: { variantId, quantity: qty } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['cart'] }); toast('success', `Added ${qty} × ${p.data.title} to your bag`); },
    onError: (e) => toast('error', e instanceof ApiError ? e.message : 'Could not add to bag')
  });
  if (p.isError) return <div className="mx-auto max-w-3xl p-10"><ErrorState error={p.error} retry={() => p.refetch()} /></div>;
  if (p.isPending) return <div className="mx-auto grid max-w-7xl gap-10 px-6 py-10 md:grid-cols-2"><Skeleton className="aspect-square" /><div className="space-y-4"><Skeleton className="h-10 w-3/4" /><Skeleton className="h-6 w-32" /><Skeleton className="h-32" /></div></div>;
  const d = p.data;
  return (
    <div className="mx-auto max-w-7xl px-6 py-10">
      <nav aria-label="Breadcrumb" className="mb-6 text-xs text-charcoal-400"><Link href="/products" className="hover:text-emerald-800">Shop</Link> / <Link href={`/products?category=${d.category}`} className="hover:text-emerald-800">{d.category_name}</Link></nav>
      <div className="grid gap-10 md:grid-cols-2 lg:gap-16">
        <div className="[perspective:1200px]">
          <div className="tilt card overflow-hidden"><img src={d.images[0]?.url} alt={d.title} className="aspect-square w-full object-cover" /></div>
        </div>
        <div>
          <p className="eyebrow">{d.seller_name}</p>
          <h1 className="display mt-2 text-4xl md:text-5xl">{d.title}</h1>
          <div className="mt-3 flex items-center gap-3 text-sm text-charcoal-400">
            {d.rating_count > 0 ? <span className="flex items-center gap-1"><Star className="h-4 w-4 fill-gold-500 text-gold-500" />{Number(d.rating_avg).toFixed(1)} · {d.rating_count} review{d.rating_count > 1 ? 's' : ''}</span> : <span>No reviews yet</span>}
            {d.brand && <Badge tone="gold">{d.brand}</Badge>}
          </div>
          <p className="mt-6 font-display text-3xl text-emerald-900">{v ? money(v.price_minor) : ''}{v?.compare_at_minor && <span className="ml-3 text-lg text-charcoal-400 line-through">{money(v.compare_at_minor)}</span>}</p>
          <p className="mt-5 leading-relaxed text-charcoal-700">{d.description}</p>
          <fieldset className="mt-7"><legend className="label">Option</legend>
            <div className="flex flex-wrap gap-2">{d.variants.map((x: any) => (
              <button key={x.id} type="button" onClick={() => { setVariant(x.id); setQty(1); }} aria-pressed={x.id === variantId} disabled={x.available <= 0}
                className={`rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${x.id === variantId ? 'border-emerald-800 bg-emerald-50 text-emerald-900 ring-2 ring-emerald-800/10' : 'border-charcoal-200 bg-white hover:border-emerald-700'} disabled:cursor-not-allowed disabled:opacity-40 disabled:line-through`}>
                {x.name}</button>))}</div>
          </fieldset>
          <p className="mt-3 text-sm">{v && (v.available <= 0 ? <span className="font-semibold text-danger">Sold out</span> : v.available <= 3 ? <span className="font-semibold text-warning">Only {v.available} left — reserved only when you check out</span> : <span className="flex items-center gap-1 text-success"><Check className="h-4 w-4" />In stock</span>)}</p>
          <div className="mt-6 flex items-center gap-3">
            <div className="flex items-center rounded-xl border border-charcoal-200 bg-white">
              <button aria-label="Decrease quantity" className="p-3 disabled:opacity-30" disabled={qty <= 1} onClick={() => setQty(qty - 1)}><Minus className="h-4 w-4" /></button>
              <span className="w-8 text-center font-semibold tabular-nums" aria-live="polite">{qty}</span>
              <button aria-label="Increase quantity" className="p-3 disabled:opacity-30" disabled={!v || qty >= Math.min(20, v.available)} onClick={() => setQty(qty + 1)}><Plus className="h-4 w-4" /></button>
            </div>
            <Button size="lg" className="flex-1" loading={add.isPending} disabled={!v || v.available <= 0 || (user && user.role !== 'CUSTOMER') || false}
              onClick={() => (user ? add.mutate() : router.push(`/login?next=/products/${id}`))}>{user && user.role !== 'CUSTOMER' ? 'Customer accounts only' : 'Add to bag'}</Button>
          </div>
          <div className="mt-8 grid grid-cols-2 gap-3 text-sm">
            <div className="flex items-start gap-3 rounded-xl bg-white p-4 shadow-soft"><Truck className="h-5 w-5 text-gold-600" /><span>Free shipping over $50</span></div>
            <div className="flex items-start gap-3 rounded-xl bg-white p-4 shadow-soft"><ShieldCheck className="h-5 w-5 text-gold-600" /><span>30-day returns</span></div>
          </div>
        </div>
      </div>
      <section className="mt-16 grid gap-10 lg:grid-cols-[1fr_1.4fr]">
        <div><h2 className="display text-2xl">Reviews</h2>
          {reviews.data?.length ? <ul className="mt-4 space-y-4">{reviews.data.map((r: any) => <li key={r.id} className="card p-5"><div className="flex items-center gap-1">{Array.from({ length: 5 }).map((_, i) => <Star key={i} className={`h-4 w-4 ${i < r.rating ? 'fill-gold-500 text-gold-500' : 'text-charcoal-200'}`} />)}</div><p className="mt-2 font-semibold">{r.title}</p><p className="mt-1 text-sm text-charcoal-700">{r.body}</p><p className="mt-2 text-xs text-charcoal-400">{r.author} · {date(r.created_at)} · Verified purchase</p></li>)}</ul>
            : <p className="mt-3 text-sm text-charcoal-400">Reviews come from verified buyers after delivery.</p>}
        </div>
        {recs.data?.items?.length > 0 && <div><h2 className="display text-2xl">You may also like</h2><div className="mt-4 grid grid-cols-2 gap-4">{recs.data.items.map((r: any) => <ProductCard key={r.id} p={r} />)}</div></div>}
      </section>
    </div>);
}
