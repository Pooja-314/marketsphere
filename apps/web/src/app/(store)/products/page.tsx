'use client';
import { Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { SlidersHorizontal } from 'lucide-react';
import { api } from '@/lib/api';
import { ProductCard, ProductCardSkeleton } from '@/components/store/ProductCard';
import { EmptyState, ErrorState, Pagination, Select } from '@/components/ui';

function Catalog() {
  const sp = useSearchParams(); const router = useRouter(); const path = usePathname();
  const set = (k: string, v: string | null) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); if (k !== 'page') n.delete('page'); router.push(`${path}?${n}`); };
  const qs = new URLSearchParams(sp); qs.set('pageSize', '12');
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api('/categories').then((r) => r.data) });
  const q = useQuery({ queryKey: ['products', qs.toString()], queryFn: () => api(`/products?${qs}`), placeholderData: keepPreviousData });
  const priceBand = sp.get('maxPrice') ? `${sp.get('minPrice') ?? 0}-${sp.get('maxPrice')}` : '';
  return (
    <div className="mx-auto max-w-7xl px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><p className="eyebrow">Collection</p><h1 className="display mt-1 text-4xl">{sp.get('q') ? `Results for “${sp.get('q')}”` : cats.data?.find((c: any) => c.slug === sp.get('category'))?.name ?? 'All products'}</h1>
          {q.data && <p className="mt-1 text-sm text-charcoal-400">{q.data.meta.total} pieces</p>}</div>
        <div className="flex flex-wrap items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-charcoal-400" aria-hidden />
          <Select aria-label="Category" value={sp.get('category') ?? ''} onChange={(e) => set('category', e.target.value || null)} className="w-auto rounded-full">
            <option value="">All categories</option>{cats.data?.map((c: any) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</Select>
          <Select aria-label="Price" value={priceBand} className="w-auto rounded-full" onChange={(e) => { const [a, b] = e.target.value.split('-'); const n = new URLSearchParams(sp); n.delete('page'); if (b) { n.set('minPrice', a); n.set('maxPrice', b); } else { n.delete('minPrice'); n.delete('maxPrice'); } router.push(`${path}?${n}`); }}>
            <option value="">Any price</option><option value="0-5000">Under $50</option><option value="5000-15000">$50 – $150</option><option value="15000-50000">$150 – $500</option><option value="50000-500000">$500+</option></Select>
          <Select aria-label="Sort" value={sp.get('sort') ?? 'newest'} onChange={(e) => set('sort', e.target.value)} className="w-auto rounded-full">
            <option value="newest">Newest</option><option value="price_asc">Price: low to high</option><option value="price_desc">Price: high to low</option><option value="rating">Top rated</option></Select>
          <label className="flex items-center gap-2 rounded-full bg-white px-3 py-2 text-sm shadow-soft"><input type="checkbox" checked={sp.get('inStock') === 'true'} onChange={(e) => set('inStock', e.target.checked ? 'true' : null)} className="accent-emerald-800" />In stock</label>
        </div>
      </div>
      <div className="gold-rule my-8" />
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : q.isPending ? (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 md:gap-6">{Array.from({ length: 8 }).map((_, i) => <ProductCardSkeleton key={i} />)}</div>
      ) : q.data!.data.length === 0 ? <EmptyState title="No pieces match" body="Try removing a filter or searching for something broader." /> : (
        <><div className={`grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 md:gap-6 transition-opacity ${q.isFetching ? 'opacity-60' : ''}`}>{q.data!.data.map((p: any) => <ProductCard key={p.id} p={p} />)}</div>
          <Pagination page={q.data!.meta.page} totalPages={q.data!.meta.totalPages} onPage={(p) => set('page', String(p))} /></>)}
    </div>);
}
export default function Page() { return <Suspense><Catalog /></Suspense>; }
