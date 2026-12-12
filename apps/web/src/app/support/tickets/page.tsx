'use client';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Badge, Button, Card, EmptyState, StatusBadge } from '@/components/ui';

export default function Page() {
  const t = useApi(['tickets'], '/support/tickets'); const d = useApi(['disputes'], '/disputes');
  const upd = useAction(({ id, status }: { id: string; status: string }) => api(`/support/tickets/${id}`, { method: 'PATCH', body: { status } }), { success: 'Ticket updated', invalidate: [['tickets']] });
  const dis = useAction(({ id, status }: { id: string; status: string }) => api(`/disputes/${id}`, { method: 'PATCH', body: { status, resolution: status === 'RESOLVED' ? 'Resolved by support' : undefined } }), { success: 'Dispute updated', invalidate: [['disputes']] });
  return (
    <DashboardShell role={['SUPPORT', 'ADMIN']} title="Tickets & disputes">
      <div className="grid gap-6 xl:grid-cols-2">
        <Card className="p-6"><h2 className="display mb-4 text-xl">Support tickets</h2>
          {t.data?.data.length ? <ul className="space-y-3">{t.data.data.map((x: any) => (
            <li key={x.id} className="rounded-xl bg-ivory p-4"><div className="flex items-center justify-between gap-2"><p className="font-semibold">{x.subject}</p><div className="flex gap-1.5">{x.priority === 'HIGH' && <Badge tone="red">high</Badge>}<StatusBadge status={x.status} /></div></div>
              <p className="mt-1 text-sm text-charcoal-700">{x.body}</p><p className="mt-1 text-xs text-charcoal-400">{x.customer_name} · {dateTime(x.created_at)}{x.order_number && ` · ${x.order_number}`}</p>
              {x.status !== 'RESOLVED' && <div className="mt-3 flex gap-2"><Button size="sm" variant="outline" onClick={() => upd.mutate({ id: x.id, status: 'PENDING' })}>Pending</Button><Button size="sm" onClick={() => upd.mutate({ id: x.id, status: 'RESOLVED' })}>Resolve</Button></div>}</li>))}</ul> : <EmptyState title="No tickets" />}</Card>
        <Card className="p-6"><h2 className="display mb-4 text-xl">Disputes</h2>
          {d.data?.data.length ? <ul className="space-y-3">{d.data.data.map((x: any) => (
            <li key={x.id} className="rounded-xl bg-ivory p-4"><div className="flex items-center justify-between"><p className="font-semibold">{x.order_number} · {x.type.replace(/_/g, ' ').toLowerCase()}</p><StatusBadge status={x.status} /></div><p className="mt-1 text-sm">{x.description}</p>
              {!['RESOLVED', 'REJECTED'].includes(x.status) && <div className="mt-3 flex gap-2"><Button size="sm" variant="outline" onClick={() => dis.mutate({ id: x.id, status: 'INVESTIGATING' })}>Investigate</Button><Button size="sm" onClick={() => dis.mutate({ id: x.id, status: 'RESOLVED' })}>Resolve</Button></div>}</li>))}</ul> : <EmptyState title="No disputes" body="Customers can open disputes from their orders." />}</Card>
      </div>
    </DashboardShell>);
}
