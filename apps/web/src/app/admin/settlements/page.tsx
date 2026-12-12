'use client';
import { useState } from 'react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { date, money } from '@/lib/format';
import { Button, Card, Input, StatusBadge, Table } from '@/components/ui';

const iso = (d: Date) => d.toISOString().slice(0, 10);
export default function Page() {
  const [start, setStart] = useState(iso(new Date(Date.now() - 30 * 86400_000))); const [end, setEnd] = useState(iso(new Date()));
  const s = useApi(['admin-settlements'], '/admin/settlements');
  const run = useAction(() => api('/admin/settlements/run', { body: { periodStart: start, periodEnd: end } }), { success: 'Settlement run complete (idempotent per period)', invalidate: [['admin-settlements']] });
  const paid = useAction((id: string) => api(`/admin/settlements/${id}/mark-paid`, { method: 'POST' }), { success: 'Marked as paid', invalidate: [['admin-settlements']] });
  return (
    <DashboardShell role="ADMIN" title="Seller settlements" subtitle="Net = gross − commission − refunds. Re-running a period never pays twice.">
      <Card className="mb-6 flex flex-wrap items-end gap-3 p-5"><div><label className="label" htmlFor="ps">Period start</label><Input id="ps" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></div>
        <div><label className="label" htmlFor="pe">Period end</label><Input id="pe" type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></div><Button loading={run.isPending} onClick={() => run.mutate()}>Run settlement</Button></Card>
      <Card className="overflow-hidden"><Table head={['Seller', 'Period', 'Gross', 'Commission', 'Refunds', 'Net', 'Status', '']} empty={!s.data?.data.length}>{s.data?.data.map((x: any) => (
        <tr key={x.id}><td className="px-4 py-3 font-semibold">{x.business_name}</td><td className="px-4 py-3 text-charcoal-400">{date(x.period_start)} – {date(x.period_end)}</td><td className="px-4 py-3">{money(x.gross_minor)}</td><td className="px-4 py-3">{money(x.commission_minor)}</td><td className="px-4 py-3">{money(x.refunds_minor)}</td><td className="px-4 py-3 font-semibold text-emerald-900">{money(x.net_minor)}</td><td className="px-4 py-3"><StatusBadge status={x.status} /></td>
          <td className="px-4 py-3 text-right">{x.status === 'PENDING' && <Button size="sm" variant="ghost" onClick={() => paid.mutate(x.id)}>Mark paid</Button>}</td></tr>))}</Table></Card>
    </DashboardShell>);
}
