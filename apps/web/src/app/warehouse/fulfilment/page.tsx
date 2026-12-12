'use client';
import { useState } from 'react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { api, newIdempotencyKey } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Badge, Button, Card, EmptyState, ErrorState, Skeleton, StatusBadge } from '@/components/ui';

function OrderFulfil({ id }: { id: string }) {
  const o = useApi(['order', id], `/orders/${id}`); const d = o.data?.data;
  const [keys] = useState(() => new Map<string, string>()); // stable idempotency key per warehouse group (retry-safe)
  const ship = useAction((items: { orderItemId: string; quantity: number }[]) => {
    const gk = items.map((i) => i.orderItemId).join(',');
    if (!keys.has(gk)) keys.set(gk, newIdempotencyKey());
    return api(`/orders/${id}/shipments`, { body: { items }, idempotencyKey: keys.get(gk) });
  }, { success: 'Shipment created & label generated', invalidate: [['order', id], ['wh-overview'], ['wh-queue'], ['wh-shipped']] });
  const advance = useAction(({ tn, status }: { tn: string; status: string }) => api(`/shipments/sandbox/${tn}/events`, { body: { status } }), { success: 'Carrier event sent (sandbox)', invalidate: [['order', id], ['wh-queue'], ['wh-shipped']] });
  if (!d) return <Skeleton className="h-24" />;
  const byWh = new Map<string, any[]>();
  d.items.filter((i: any) => i.quantity > i.fulfilled_qty).forEach((i: any) => byWh.set(i.warehouse_id, [...(byWh.get(i.warehouse_id) ?? []), i]));
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-3"><p className="font-display text-lg text-emerald-900">{d.orderNumber}</p><StatusBadge status={d.status} /><span className="text-xs text-charcoal-400">paid {d.paidAt ? dateTime(d.paidAt) : '—'}</span></div>
      <p className="mt-1 text-sm text-charcoal-700">{d.items.map((i: any) => `${i.quantity} × ${i.product_title}`).join(' · ')}</p>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {[...byWh.entries()].map(([wh, items]) => (
          <div key={wh} className="rounded-xl bg-ivory p-3"><p className="text-xs font-semibold text-charcoal-400">Pick list</p>
            {items.map((i) => <p key={i.id} className="text-sm"><span className="font-mono text-xs">{i.sku}</span> · {i.product_title} × {i.quantity - i.fulfilled_qty}</p>)}
            <Button size="sm" className="mt-2" loading={ship.isPending} onClick={() => ship.mutate(items.map((i) => ({ orderItemId: i.id, quantity: i.quantity - i.fulfilled_qty })))}>Pack & create label</Button></div>))}
        {d.shipments.map((s: any) => (
          <div key={s.id} className="rounded-xl border border-ivory-200 p-3 text-sm"><p className="font-mono text-xs">{s.tracking_number}</p><p>{s.carrier} · <StatusBadge status={s.status} /></p>
            {s.status !== 'DELIVERED' && <div className="mt-2 flex gap-1.5">{['IN_TRANSIT', 'DELIVERED'].map((st) => <Button key={st} size="sm" variant="outline" onClick={() => advance.mutate({ tn: s.tracking_number, status: st })}>{st === 'IN_TRANSIT' ? 'Mark in transit' : 'Mark delivered'}</Button>)}<Badge tone="gold">sandbox carrier</Badge></div>}</div>))}
      </div>
    </Card>);
}

export default function Page() {
  const q = useApi(['wh-queue'], '/warehouse/overview'); const shipped = useApi(['wh-shipped'], '/orders?status=SHIPPED&pageSize=10');
  return (
    <DashboardShell role={['WAREHOUSE', 'ADMIN']} title="Fulfilment" subtitle="Pick, pack and ship paid orders. Partial shipments are supported per warehouse.">
      {q.isError ? <ErrorState error={q.error} /> : q.isPending ? <Skeleton className="h-48" /> : q.data!.data.fulfilmentQueue.length === 0 ? <EmptyState title="Nothing to fulfil" body="Paid orders appear here automatically." /> :
        <div className="space-y-4">{q.data!.data.fulfilmentQueue.map((o: any) => <OrderFulfil key={o.id} id={o.id} />)}</div>}
      {shipped.data?.data.length > 0 && <><h2 className="display mb-3 mt-10 text-xl">In transit</h2><div className="space-y-4">{shipped.data!.data.map((o: any) => <OrderFulfil key={o.id} id={o.id} />)}</div></>}
    </DashboardShell>);
}
