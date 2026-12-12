'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Lock, Tag } from 'lucide-react';
import { addressSchema } from '@marketsphere/shared';
import { api, ApiError, newIdempotencyKey } from '@/lib/api';
import { money } from '@/lib/format';
import { RequireRole } from '@/components/layout/RequireRole';
import { Button, ErrorState, Field, Input, Select, Skeleton } from '@/components/ui';

type Addr = z.input<typeof addressSchema>;
function Checkout() {
  const router = useRouter(); const qc = useQueryClient();
  const idem = useRef(newIdempotencyKey()); // one key per checkout attempt: double-clicks/retries can't create two orders
  const f = useForm<Addr>({ resolver: zodResolver(addressSchema), defaultValues: { country: 'US' } });
  const country = f.watch('country') || 'US';
  const [coupon, setCoupon] = useState(''); const [applied, setApplied] = useState<string | undefined>();
  const quote = useQuery({ queryKey: ['quote', country, applied], queryFn: () => api('/cart/quote', { body: { country, couponCode: applied } }).then((r) => r.data), retry: false });
  const [couponErr, setCouponErr] = useState<string | null>(null);
  useEffect(() => { if (quote.error instanceof ApiError && quote.error.code.startsWith('COUPON')) { setCouponErr(quote.error.message); setApplied(undefined); } }, [quote.error]);
  const place = useMutation({
    mutationFn: (a: Addr) => api('/orders', { body: { shippingAddress: a, couponCode: applied }, idempotencyKey: idem.current }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['cart'] }); router.push(`/orders/${r.data.id}?placed=1`); }
  });
  const errs = f.formState.errors;
  if (quote.isPending) return <Skeleton className="h-96" />;
  if (quote.error instanceof ApiError && quote.error.code === 'CART_EMPTY') return <ErrorState error={quote.error} />;
  const q = quote.data;
  return (
    <form onSubmit={f.handleSubmit((a) => place.mutate(a))} className="grid gap-8 lg:grid-cols-[1fr_380px]" noValidate>
      <div className="card p-6 md:p-8">
        <h2 className="display text-2xl">Shipping address</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Full name" htmlFor="fullName" error={errs.fullName?.message}><Input id="fullName" autoComplete="name" invalid={!!errs.fullName} {...f.register('fullName')} /></Field></div>
          <div className="sm:col-span-2"><Field label="Address line 1" htmlFor="line1" error={errs.line1?.message}><Input id="line1" autoComplete="address-line1" invalid={!!errs.line1} {...f.register('line1')} /></Field></div>
          <div className="sm:col-span-2"><Field label="Address line 2 (optional)" htmlFor="line2"><Input id="line2" autoComplete="address-line2" {...f.register('line2')} /></Field></div>
          <Field label="City" htmlFor="city" error={errs.city?.message}><Input id="city" autoComplete="address-level2" invalid={!!errs.city} {...f.register('city')} /></Field>
          <Field label="State / region" htmlFor="state" error={errs.state?.message}><Input id="state" autoComplete="address-level1" invalid={!!errs.state} {...f.register('state')} /></Field>
          <Field label="Postal code" htmlFor="postalCode" error={errs.postalCode?.message}><Input id="postalCode" autoComplete="postal-code" invalid={!!errs.postalCode} {...f.register('postalCode')} /></Field>
          <Field label="Country" htmlFor="country" error={errs.country?.message}><Select id="country" {...f.register('country')}><option value="US">United States</option><option value="IN">India</option><option value="GB">United Kingdom</option><option value="CA">Canada</option></Select></Field>
        </div>
        <p className="mt-6 flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900"><Lock className="h-4 w-4" />Payment runs on a sandbox provider — you&apos;ll confirm a test card on the next screen. No real charge.</p>
      </div>
      <aside className="card h-fit p-6">
        <h2 className="display text-xl">Order summary</h2>
        <ul className="mt-4 space-y-2 text-sm">{q?.items.map((i: any) => <li key={i.sku} className="flex justify-between gap-3"><span className="truncate">{i.quantity} × {i.title}</span><span>{money(i.unitPriceMinor * i.quantity)}</span></li>)}</ul>
        <div className="mt-5 flex gap-2">
          <div className="relative flex-1"><Tag className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-charcoal-400" aria-hidden /><Input aria-label="Coupon code" placeholder="Coupon code" value={coupon} onChange={(e) => setCoupon(e.target.value.toUpperCase())} className="pl-9" /></div>
          <Button type="button" variant="outline" onClick={() => { setCouponErr(null); setApplied(coupon || undefined); }}>Apply</Button>
        </div>
        {couponErr && <p className="mt-2 text-xs font-medium text-danger" role="alert">{couponErr}</p>}
        {applied && !couponErr && q?.discountMinor > 0 && <p className="mt-2 text-xs font-semibold text-success">{applied} applied</p>}
        <dl className="mt-5 space-y-2 border-t border-ivory-200 pt-4 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd>{money(q?.subtotalMinor)}</dd></div>
          {q?.discountMinor > 0 && <div className="flex justify-between text-success"><dt>Discount</dt><dd>−{money(q.discountMinor)}</dd></div>}
          <div className="flex justify-between"><dt>Shipping</dt><dd>{q?.shippingMinor ? money(q.shippingMinor) : 'Free'}</dd></div>
          <div className="flex justify-between"><dt>Tax</dt><dd>{money(q?.taxMinor)}</dd></div>
          <div className="flex justify-between border-t border-ivory-200 pt-3 text-base font-bold text-emerald-900"><dt>Total</dt><dd className="font-display text-xl">{money(q?.totalMinor)}</dd></div>
        </dl>
        {place.error && <p role="alert" className="mt-4 rounded-xl bg-red-50 px-3 py-2.5 text-sm font-medium text-danger">{(place.error as ApiError).message}</p>}
        <Button type="submit" size="lg" className="mt-5 w-full" loading={place.isPending}>Place order</Button>
        <p className="mt-2 text-center text-[11px] text-charcoal-400">Totals are calculated by the server; what you see is what you pay.</p>
      </aside>
    </form>);
}
export default function Page() { return <div className="mx-auto max-w-6xl px-6 py-10"><h1 className="display mb-8 text-4xl">Checkout</h1><RequireRole roles={['CUSTOMER']}><Checkout /></RequireRole></div>; }
