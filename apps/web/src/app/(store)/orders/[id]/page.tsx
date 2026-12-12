'use client';
import { Suspense, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CreditCard, RotateCcw, Sparkles, Star } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { date, dateTime, money, titleCase } from '@/lib/format';
import { RequireRole } from '@/components/layout/RequireRole';
import { OrderTimeline } from '@/components/store/OrderTimeline';
import { useToast } from '@/components/ui/toast';
import { Badge, Button, Card, ErrorState, Input, Skeleton, StatusBadge, Textarea } from '@/components/ui';

function useCountdown(iso?: string) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!iso) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [iso]);
  if (!iso) return null;
  const s = Math.max(0, Math.floor((new Date(iso).getTime() - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function Order() {
  const { id } = useParams<{ id: string }>(); const placed = useSearchParams().get('placed');
  const qc = useQueryClient(); const toast = useToast();
  const o = useQuery({ queryKey: ['order', id], queryFn: () => api(`/orders/${id}`).then((r) => r.data) });
  const el = useQuery({ queryKey: ['eligibility', id], queryFn: () => api(`/orders/${id}/return-eligibility`).then((r) => r.data), enabled: !!o.data && ['DELIVERED', 'RETURN_REQUESTED', 'PARTIALLY_REFUNDED'].includes(o.data.status) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['order', id] }); qc.invalidateQueries({ queryKey: ['eligibility', id] }); qc.invalidateQueries({ queryKey: ['orders'] }); };
  const onErr = (e: unknown) => toast('error', e instanceof ApiError ? e.message : 'Something went wrong');
  const pay = useMutation({ mutationFn: (outcome: 'success' | 'decline') => api('/payments/sandbox/confirm', { body: { orderId: id, outcome } }), onSuccess: (r) => { refresh(); toast(r.data.result.action === 'order_paid' ? 'success' : 'error', r.data.result.action === 'order_paid' ? 'Payment confirmed — thank you!' : 'Card declined (sandbox). You can try again.'); }, onError: onErr });
  const cancel = useMutation({ mutationFn: () => api(`/orders/${id}/cancel`, { method: 'POST' }), onSuccess: () => { refresh(); toast('success', 'Order cancelled and items released'); }, onError: onErr });
  const [sel, setSel] = useState<Record<string, number>>({}); const [reason, setReason] = useState('');
  const ret = useMutation({ mutationFn: () => api('/returns', { body: { orderId: id, reason, items: Object.entries(sel).filter(([, q]) => q > 0).map(([orderItemId, quantity]) => ({ orderItemId, quantity })) } }),
    onSuccess: () => { refresh(); setSel({}); setReason(''); toast('success', 'Return requested — we usually review within one business day'); }, onError: onErr });
  const countdown = useCountdown(o.data?.status === 'PENDING_PAYMENT' ? o.data?.reservationExpiresAt : undefined);
  if (o.isError) return <ErrorState error={o.error} retry={() => o.refetch()} />;
  if (o.isPending) return <Skeleton className="h-96" />;
  const d = o.data;
  return (
    <div className="space-y-6">
      {placed && d.status === 'PENDING_PAYMENT' && <div className="flex items-center gap-3 rounded-xl2 bg-emerald-50 px-5 py-4 text-emerald-900"><CheckCircle2 className="h-5 w-5" />Order placed. Your items are reserved while you complete payment.</div>}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><p className="eyebrow">Order</p><h1 className="display text-4xl">{d.orderNumber}</h1><p className="text-sm text-charcoal-400">Placed {dateTime(d.createdAt)}</p></div><StatusBadge status={d.status} />
      </div>
      <Card className="p-6"><OrderTimeline status={d.status} history={d.history} /></Card>

      {d.status === 'PENDING_PAYMENT' && (
        <Card className="border-l-4 border-gold-500 p-6">
          <div className="flex flex-wrap items-center gap-4">
            <CreditCard className="h-6 w-6 text-gold-600" />
            <div className="flex-1"><p className="font-semibold text-emerald-900">Complete payment — {money(d.totalMinor)}</p><p className="text-sm text-charcoal-400">Reservation expires in <span className="font-semibold tabular-nums text-charcoal-700">{countdown}</span>. <Badge tone="gold">Sandbox card</Badge></p></div>
            <Button variant="gold" loading={pay.isPending && pay.variables === 'success'} onClick={() => pay.mutate('success')}>Pay with test card</Button>
            <Button variant="outline" loading={pay.isPending && pay.variables === 'decline'} onClick={() => pay.mutate('decline')}>Simulate decline</Button>
            <Button variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel order</Button>
          </div>
        </Card>)}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <Card className="divide-y divide-ivory-200">
          {d.items.map((i: any) => (
            <div key={i.id} className="flex items-center gap-4 p-4"><img src={i.image_url} alt="" className="h-16 w-16 rounded-xl object-cover" />
              <div className="flex-1"><p className="font-semibold">{i.product_title}</p><p className="text-xs text-charcoal-400">{i.sku} · Qty {i.quantity}{i.fulfilled_qty > 0 && ` · ${i.fulfilled_qty} shipped`}{i.refunded_qty > 0 && ` · ${i.refunded_qty} refunded`}</p></div>
              <p className="font-semibold">{money(i.line_total_minor)}</p>
              {d.status === 'DELIVERED' && <ReviewButton productId={i.product_id} />}
            </div>))}
          {d.shipments.length > 0 && <div className="p-4"><p className="label">Shipments</p>{d.shipments.map((s: any) => <p key={s.id} className="text-sm">{s.carrier} · <span className="font-mono">{s.tracking_number}</span> · <StatusBadge status={s.status} /></p>)}</div>}
        </Card>
        <Card className="h-fit p-6">
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between"><dt>Subtotal</dt><dd>{money(d.subtotalMinor)}</dd></div>
            {d.discountMinor > 0 && <div className="flex justify-between text-success"><dt>Discount</dt><dd>−{money(d.discountMinor)}</dd></div>}
            <div className="flex justify-between"><dt>Shipping</dt><dd>{money(d.shippingMinor)}</dd></div><div className="flex justify-between"><dt>Tax</dt><dd>{money(d.taxMinor)}</dd></div>
            <div className="flex justify-between border-t border-ivory-200 pt-2 font-bold text-emerald-900"><dt>Total</dt><dd>{money(d.totalMinor)}</dd></div>
            {d.refundedMinor > 0 && <div className="flex justify-between text-gold-600"><dt>Refunded</dt><dd>{money(d.refundedMinor)}</dd></div>}
          </dl>
          <p className="label mt-5">Ship to</p><p className="text-sm text-charcoal-700">{d.shippingAddress.fullName}<br />{d.shippingAddress.line1}<br />{d.shippingAddress.city}, {d.shippingAddress.state} {d.shippingAddress.postalCode}</p>
        </Card>
      </div>

      {d.returns.length > 0 && <Card className="p-6"><h2 className="display text-xl">Returns</h2>{d.returns.map((r: any) => <p key={r.id} className="mt-2 text-sm">{date(r.created_at)} · {r.reason} · <StatusBadge status={r.status} /></p>)}</Card>}

      {el.data && (el.data.eligible ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card className="p-6">
            <h2 className="display flex items-center gap-2 text-xl"><RotateCcw className="h-5 w-5 text-gold-600" />Request a return</h2>
            <p className="mt-1 text-xs text-charcoal-400">Return by {el.data.deadline ? date(el.data.deadline) : '—'} · {el.data.policy}</p>
            <div className="mt-4 space-y-2">{el.data.lines.filter((l: any) => l.returnableQty > 0).map((l: any) => (
              <label key={l.orderItemId} className="flex items-center justify-between gap-3 rounded-xl bg-ivory px-3 py-2 text-sm"><span>{l.title}</span>
                <Input type="number" min={0} max={l.returnableQty} value={sel[l.orderItemId] ?? 0} onChange={(e) => setSel({ ...sel, [l.orderItemId]: Math.min(l.returnableQty, Math.max(0, Number(e.target.value))) })} className="w-20" aria-label={`Quantity of ${l.title} to return`} /></label>))}</div>
            <Textarea className="mt-3" placeholder="Tell us what went wrong (min. 5 characters)" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Return reason" />
            <Button className="mt-3" loading={ret.isPending} disabled={reason.trim().length < 5 || !Object.values(sel).some((q) => q > 0)} onClick={() => ret.mutate()}>Submit return</Button>
          </Card>
          <AgentReturn orderNumber={d.orderNumber} onDone={refresh} />
        </div>
      ) : d.status !== 'PENDING_PAYMENT' && d.status !== 'CANCELLED' && el.data.reasons.length > 0 && <p className="text-sm text-charcoal-400">Returns: {el.data.reasons.join('; ')}</p>)}
    </div>);
}

function ReviewButton({ productId }: { productId: string }) {
  const [open, setOpen] = useState(false); const [rating, setRating] = useState(5); const [title, setTitle] = useState(''); const toast = useToast();
  const m = useMutation({ mutationFn: () => api('/reviews', { body: { productId, rating, title, body: '' } }), onSuccess: () => { setOpen(false); toast('success', 'Thanks for your review!'); }, onError: (e) => toast('error', (e as ApiError).message) });
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}><Star className="h-3.5 w-3.5" />Review</Button>;
  return (<div className="flex items-center gap-2"><select aria-label="Rating" value={rating} onChange={(e) => setRating(Number(e.target.value))} className="input w-16 py-1.5">{[5, 4, 3, 2, 1].map((r) => <option key={r}>{r}</option>)}</select>
    <Input aria-label="Review title" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} className="w-32 py-1.5" /><Button size="sm" loading={m.isPending} disabled={title.length < 2} onClick={() => m.mutate()}>Post</Button></div>);
}

/** Bounded agent workflow in the UI: the AI proposes, the customer explicitly confirms before anything is written. */
function AgentReturn({ orderNumber, onDone }: { orderNumber: string; onDone: () => void }) {
  const [goal, setGoal] = useState(`My item from ${orderNumber} arrived damaged and I want to return it`);
  const [run, setRun] = useState<any>(null); const toast = useToast();
  const start = useMutation({ mutationFn: () => api('/ai/agent/runs', { body: { goal, orderNumber } }).then((r) => r.data), onSuccess: setRun, onError: (e) => toast('error', (e as ApiError).message) });
  const decide = useMutation({ mutationFn: (decision: 'APPROVE' | 'REJECT') => api(`/ai/agent/runs/${run.id}/confirm`, { body: { approvalId: run.approvals[0].id, decision } }).then((r) => r.data),
    onSuccess: (r) => { setRun(r); onDone(); }, onError: (e) => toast('error', (e as ApiError).message) });
  const pending = run?.state === 'AWAITING_APPROVAL';
  return (
    <Card className="relative overflow-hidden p-6">
      <div className="pointer-events-none absolute -right-12 -top-12 h-40 w-40 rounded-full bg-gold-500/10 blur-2xl" />
      <h2 className="display flex items-center gap-2 text-xl"><Sparkles className="h-5 w-5 text-gold-600" />Let the assistant handle it</h2>
      <p className="mt-1 text-xs text-charcoal-400">The assistant checks eligibility and prepares the return. Nothing is submitted until you confirm.</p>
      {!run && <><Textarea className="mt-3" value={goal} onChange={(e) => setGoal(e.target.value)} aria-label="Describe what you need" /><Button className="mt-3" variant="gold" loading={start.isPending} onClick={() => start.mutate()}>Ask the assistant</Button></>}
      {run && (
        <div className="mt-4 space-y-3 text-sm">
          <div className="flex items-center gap-2"><StatusBadge status={run.state} /><span className="text-xs text-charcoal-400">{run.toolCalls.length} checks · prompt {run.promptVersion}</span></div>
          <ul className="space-y-1 text-xs text-charcoal-400">{run.toolCalls.map((t: any) => <li key={t.step}>✓ {titleCase(t.tool)} <span className="text-[10px]">({t.status.toLowerCase()})</span></li>)}</ul>
          <p className="rounded-xl bg-ivory px-3 py-2.5">{run.summary}</p>
          {pending && <div className="flex gap-2"><Button loading={decide.isPending && decide.variables === 'APPROVE'} onClick={() => decide.mutate('APPROVE')}>Confirm return</Button><Button variant="outline" loading={decide.isPending && decide.variables === 'REJECT'} onClick={() => decide.mutate('REJECT')}>No thanks</Button></div>}
          <p className="text-[11px] text-charcoal-400">{run.disclaimer}</p>
        </div>)}
    </Card>);
}
export default function Page() { return <div className="mx-auto max-w-5xl px-6 py-10"><RequireRole roles={['CUSTOMER']}><Suspense><Order /></Suspense></RequireRole></div>; }
