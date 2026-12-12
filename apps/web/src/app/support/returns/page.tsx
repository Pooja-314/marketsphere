'use client';
import { useState } from 'react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { api, newIdempotencyKey } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Button, Card, EmptyState, ErrorState, Input, Select, Skeleton, StatusBadge } from '@/components/ui';

export default function Page() {
  const [status, setStatus] = useState('REQUESTED');
  const r = useApi(['returns', status], `/returns?pageSize=50${status ? `&status=${status}` : ''}`);
  const inv = [['returns'], ['support-overview']];
  const act = useAction(({ id, action }: { id: string; action: string }) => api(`/returns/${id}`, { method: 'PATCH', body: { action } }), { success: 'Return updated', invalidate: inv });
  const refund = useAction((id: string) => api(`/returns/${id}/refund`, { method: 'POST' }), { success: 'Refund issued to original payment method', invalidate: inv });
  const [orderId, setOrderId] = useState(''); const [amount, setAmount] = useState(''); const [reason, setReason] = useState('');
  const goodwill = useAction(() => api('/refunds', { body: { orderId, amountMinor: Math.round(Number(amount) * 100), reason }, idempotencyKey: newIdempotencyKey() }), { success: 'Goodwill refund issued' });
  return (
    <DashboardShell role={['SUPPORT', 'ADMIN']} title="Returns & refunds" subtitle="Approve → receive (restocks) → refund. Each return can be refunded exactly once."
      actions={<Select aria-label="Filter returns" value={status} onChange={(e) => setStatus(e.target.value)} className="w-44"><option value="">All</option>{['REQUESTED', 'APPROVED', 'RECEIVED', 'REFUNDED', 'REJECTED'].map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}</Select>}>
      {r.isError ? <ErrorState error={r.error} /> : r.isPending ? <Skeleton className="h-48" /> : !r.data!.data.length ? <EmptyState title="No returns in this state" /> : (
        <div className="grid gap-4 lg:grid-cols-2">{r.data!.data.map((x: any) => (
          <Card key={x.id} className="p-5">
            <div className="flex items-center justify-between"><p className="font-display text-lg text-emerald-900">{x.order_number}</p><StatusBadge status={x.status} /></div>
            <p className="text-xs text-charcoal-400">{x.customer_name} · {dateTime(x.created_at)}</p>
            <p className="mt-3 rounded-xl bg-ivory px-3 py-2 text-sm">“{x.reason}”</p>
            <ul className="mt-2 text-sm">{x.items?.map((i: any) => <li key={i.orderItemId}>{i.quantity} × {i.title} <span className="font-mono text-xs text-charcoal-400">{i.sku}</span></li>)}</ul>
            <div className="mt-4 flex flex-wrap gap-2">
              {x.status === 'REQUESTED' && <><Button size="sm" onClick={() => act.mutate({ id: x.id, action: 'approve' })}>Approve</Button><Button size="sm" variant="outline" onClick={() => act.mutate({ id: x.id, action: 'reject' })}>Reject</Button></>}
              {x.status === 'APPROVED' && <Button size="sm" variant="outline" onClick={() => act.mutate({ id: x.id, action: 'receive' })}>Mark received (restock)</Button>}
              {['APPROVED', 'RECEIVED'].includes(x.status) && <Button size="sm" variant="gold" loading={refund.isPending && refund.variables === x.id} onClick={() => refund.mutate(x.id)}>Issue refund</Button>}
            </div>
          </Card>))}</div>)}
      <Card className="mt-8 p-6"><h2 className="display text-xl">Goodwill refund</h2><p className="text-xs text-charcoal-400">Bounded by the captured amount; each submission uses a fresh idempotency key so network retries never double-refund.</p>
        <div className="mt-4 grid gap-3 md:grid-cols-[1fr_140px_1fr_auto]"><Input aria-label="Order ID" placeholder="Order ID (uuid)" value={orderId} onChange={(e) => setOrderId(e.target.value)} /><Input aria-label="Amount" type="number" placeholder="Amount $" value={amount} onChange={(e) => setAmount(e.target.value)} /><Input aria-label="Reason" placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button loading={goodwill.isPending} disabled={!orderId || !amount || reason.length < 5} onClick={() => goodwill.mutate()}>Refund</Button></div></Card>
    </DashboardShell>);
}
