'use client';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { date, money } from '@/lib/format';
import { Badge, Button, Card, EmptyState, StatusBadge, Table } from '@/components/ui';

export default function Page() {
  const apps = useApi(['applications'], '/admin/seller-applications?status=PENDING'); const sellers = useApi(['sellers'], '/admin/sellers');
  const decide = useAction(({ id, decision }: { id: string; decision: string }) => api(`/admin/seller-applications/${id}/decision`, { body: { decision, note: decision === 'REJECT' ? 'Documents incomplete' : undefined } }), { success: 'Decision recorded', invalidate: [['applications'], ['sellers']] });
  const toggle = useAction(({ id, status }: { id: string; status: string }) => api(`/admin/sellers/${id}`, { method: 'PATCH', body: { status } }), { success: 'Seller updated', invalidate: [['sellers']] });
  return (
    <DashboardShell role="ADMIN" title="Sellers" subtitle="Onboarding approvals and seller performance">
      <h2 className="display mb-3 text-xl">Pending applications</h2>
      {apps.data?.data.length ? <div className="grid gap-4 lg:grid-cols-2">{apps.data.data.map((a: any) => (
        <Card key={a.id} className="p-5"><div className="flex items-center justify-between"><p className="font-display text-lg text-emerald-900">{a.business_name}</p><Badge tone="amber">pending</Badge></div>
          <p className="text-xs text-charcoal-400">{a.full_name} · {a.email} · applied {date(a.created_at)}</p><p className="mt-2 text-sm">Tax ID <span className="font-mono">{a.tax_id}</span> · {a.contact_phone}</p>
          <p className="mt-1 text-sm text-charcoal-700">{a.description}</p><p className="mt-2 text-xs">{a.documents?.length ?? 0} verification document(s)</p>
          <div className="mt-4 flex gap-2"><Button size="sm" onClick={() => decide.mutate({ id: a.id, decision: 'APPROVE' })}>Approve</Button><Button size="sm" variant="outline" onClick={() => decide.mutate({ id: a.id, decision: 'REJECT' })}>Reject</Button></div></Card>))}</div>
        : <Card><EmptyState title="Review queue is empty" /></Card>}
      <Card className="mt-8 overflow-hidden"><h2 className="display p-5 pb-0 text-xl">All sellers</h2>
        <Table head={['Seller', 'Contact', 'Products', 'GMV', 'Commission', 'Status', '']}>{sellers.data?.data.map((s: any) => (
          <tr key={s.id}><td className="px-4 py-3 font-semibold">{s.business_name}</td><td className="px-4 py-3 text-charcoal-400">{s.email}</td><td className="px-4 py-3">{s.products}</td><td className="px-4 py-3">{money(s.gmv_minor)}</td><td className="px-4 py-3">{(s.commission_bps / 100).toFixed(1)}%</td>
            <td className="px-4 py-3"><StatusBadge status={s.status === 'APPROVED' ? 'ACTIVE' : 'SUSPENDED'} /></td>
            <td className="px-4 py-3 text-right"><Button size="sm" variant="ghost" onClick={() => toggle.mutate({ id: s.id, status: s.status === 'APPROVED' ? 'SUSPENDED' : 'APPROVED' })}>{s.status === 'APPROVED' ? 'Suspend' : 'Reinstate'}</Button></td></tr>))}</Table></Card>
    </DashboardShell>);
}
