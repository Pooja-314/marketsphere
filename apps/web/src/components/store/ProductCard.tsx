import Link from 'next/link';
import { Star } from 'lucide-react';
import { money } from '@/lib/format';

export interface ProductSummary { id: string; title: string; price_minor: number; compare_at_minor?: number | null; image_url?: string | null; rating_avg?: number; rating_count?: number; seller_name?: string; available?: number; category_name?: string; explanation?: string }

export function ProductCard({ p }: { p: ProductSummary }) {
  const sale = p.compare_at_minor && p.compare_at_minor > p.price_minor;
  return (
    <Link href={`/products/${p.id}`} className="tilt group card block overflow-hidden hover:shadow-lift">
      <div className="relative aspect-[4/5] overflow-hidden bg-gradient-to-br from-ivory to-ivory-200">
        {p.image_url ? <img src={p.image_url} alt="" className="h-full w-full object-cover transition duration-700 group-hover:scale-[1.04]" loading="lazy" /> : null}
        {sale && <span className="absolute left-3 top-3 rounded-full bg-gold-500 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-950">Save {Math.round(100 - (p.price_minor / p.compare_at_minor!) * 100)}%</span>}
        {p.available === 0 && <span className="absolute inset-x-3 bottom-3 rounded-lg bg-charcoal/85 py-1.5 text-center text-xs font-semibold text-white">Sold out</span>}
        {p.available !== undefined && p.available > 0 && p.available <= 3 && <span className="absolute inset-x-3 bottom-3 rounded-lg bg-white/90 py-1.5 text-center text-xs font-semibold text-danger">Only {p.available} left</span>}
      </div>
      <div className="p-4">
        {p.seller_name && <p className="text-[11px] font-semibold uppercase tracking-wider text-gold-600">{p.seller_name}</p>}
        <h3 className="mt-1 line-clamp-1 font-semibold text-charcoal-700 group-hover:text-emerald-800">{p.title}</h3>
        <div className="mt-2 flex items-center justify-between">
          <p className="font-display text-lg text-emerald-900">{money(p.price_minor)}{sale && <span className="ml-2 text-sm text-charcoal-400 line-through">{money(p.compare_at_minor!)}</span>}</p>
          {!!p.rating_count && <span className="flex items-center gap-1 text-xs text-charcoal-400"><Star className="h-3.5 w-3.5 fill-gold-500 text-gold-500" />{Number(p.rating_avg).toFixed(1)}</span>}
        </div>
        {p.explanation && <p className="mt-2 line-clamp-2 text-xs text-charcoal-400">{p.explanation}</p>}
      </div>
    </Link>);
}

export const ProductCardSkeleton = () => (
  <div className="card overflow-hidden"><div className="skeleton aspect-[4/5] rounded-none" /><div className="space-y-2 p-4"><div className="skeleton h-3 w-20" /><div className="skeleton h-4 w-3/4" /><div className="skeleton h-5 w-16" /></div></div>);
