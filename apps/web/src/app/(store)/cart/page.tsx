'use client';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { money } from '@/lib/format';
import { RequireRole } from '@/components/layout/RequireRole';
import { Button, EmptyState, ErrorState, Skeleton } from '@/components/ui';

function Cart() {
  const qc = useQueryClient();
  const cart = useQuery({ queryKey: ['cart'], queryFn: () => api('/cart').then((r) => r.data) });
  const setQty = useMutation({ mutationFn: ({ v, q }: { v: string; q: number }) => api(`/cart/items/${v}`, { method: 'PATCH', body: { quantity: q } }), onSuccess: (r) => qc.setQueryData(['cart'], r.data) });
  if (cart.isError) return <ErrorState error={cart.error} retry={() => cart.refetch()} />;
  if (cart.isPending) return <Skeleton className="h-64" />;
  const c = cart.data;
  if (!c.items.length) return <EmptyState title="Your bag is empty" body="Pieces you add will appear here." action={<Link href="/products"><Button>Start shopping</Button></Link>} />;
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_360px]">
      <ul className="card divide-y divide-ivory-200">{c.items.map((i: any) => (
        <li key={i.variant_id} className="flex gap-4 p-4">
          <img src={i.image_url} alt="" className="h-24 w-24 rounded-xl object-cover" />
          <div className="flex-1">
            <Link href={`/products/${i.product_id}`} className="font-semibold hover:text-emerald-800">{i.title}</Link>
            <p className="text-xs text-charcoal-400">{i.variant_name} · {i.seller_name}</p>
            {i.stockWarning && <p className="mt-1 text-xs font-semibold text-warning">{i.stockWarning}</p>}
            <div className="mt-3 flex items-center gap-2">
              <div className="flex items-center rounded-lg border border-charcoal-200">
                <button aria-label="Decrease" className="p-2" onClick={() => setQty.mutate({ v: i.variant_id, q: i.quantity - 1 })}><Minus className="h-3.5 w-3.5" /></button>
                <span className="w-6 text-center text-sm font-semibold">{i.quantity}</span>
                <button aria-label="Increase" className="p-2 disabled:opacity-30" disabled={i.quantity >= 20} onClick={() => setQty.mutate({ v: i.variant_id, q: i.quantity + 1 })}><Plus className="h-3.5 w-3.5" /></button>
              </div>
              <button aria-label={`Remove ${i.title}`} className="rounded-lg p-2 text-charcoal-400 hover:bg-red-50 hover:text-danger" onClick={() => setQty.mutate({ v: i.variant_id, q: 0 })}><Trash2 className="h-4 w-4" /></button>
            </div>
          </div>
          <p className="font-display text-lg text-emerald-900">{money(i.lineTotalMinor)}</p>
        </li>))}</ul>
      <aside className="card h-fit p-6">
        <h2 className="display text-xl">Summary</h2>
        <dl className="mt-4 space-y-2 text-sm"><div className="flex justify-between"><dt>Subtotal ({c.itemCount} items)</dt><dd className="font-semibold">{money(c.subtotalMinor)}</dd></div>
          <div className="flex justify-between text-charcoal-400"><dt>Shipping & tax</dt><dd>Calculated at checkout</dd></div></dl>
        <Link href="/checkout"><Button size="lg" className="mt-6 w-full">Checkout</Button></Link>
        <p className="mt-3 text-center text-xs text-charcoal-400">Items are reserved for 15 minutes when you place the order.</p>
      </aside>
    </div>);
}
export default function Page() { return <div className="mx-auto max-w-6xl px-6 py-10"><h1 className="display mb-8 text-4xl">Your bag</h1><RequireRole roles={['CUSTOMER']}><Cart /></RequireRole></div>; }
