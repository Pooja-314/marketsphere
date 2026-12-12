'use client';
import { useState } from 'react';
import { Search } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { useApi } from '@/lib/hooks';
import { date, money } from '@/lib/format';
import { Card, EmptyState, Input, Skeleton, StatusBadge } from '@/components/ui';

export default function Page() {
  const [q, setQ] = useState(''); const [sel, setSel] = useState<string | null>(null);
  const list = useApi(['cust-search', q], `/support/customers?q=${encodeURIComponent(q)}`, q.length >= 2);
  const c = useApi(['cust', sel], `/support/customers/${sel}`, !!sel);
  return (
    <DashboardShell role={['SUPPORT', 'ADMIN']} title="Customer lookup" subtitle="Every lookup is recorded in the audit log">
      <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
        <Card className="p-4"><div className="relative"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-charcoal-400" /><Input aria-label="Search customers" placeholder="Name or email (min 2 chars)" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" /></div>
          <ul className="mt-3 space-y-1">{list.data?.data.map((u: any) => <li key={u.id}><button onClick={() => setSel(u.id)} className={`w-full rounded-xl px-3 py-2.5 text-left text-sm ${sel === u.id ? 'bg-emerald-50 ring-1 ring-emerald-800/20' : 'hover:bg-ivory'}`}><p className="font-semibold">{u.full_name}</p><p className="text-xs text-charcoal-400">{u.email} · {u.orders} orders · {money(u.lifetime_minor)}</p></button></li>)}</ul></Card>
        {!sel ? <EmptyState title="Select a customer" body="Search by name or email to see orders, returns and tickets." /> : c.isPending ? <Skeleton className="h-64" /> : c.data && (
          <div className="space-y-4">
            <Card className="p-6"><h2 className="display text-2xl">{c.data.data.full_name}</h2><p className="text-sm text-charcoal-400">{c.data.data.email} · customer since {date(c.data.data.created_at)}</p></Card>
            <Card className="p-6"><h3 className="display mb-3 text-lg">Orders</h3>{c.data.data.orders.map((o: any) => <p key={o.id} className="flex items-center justify-between border-b border-ivory-200 py-2 text-sm last:border-0"><span className="font-semibold">{o.order_number}</span><span>{money(o.total_minor)}</span><StatusBadge status={o.status} /></p>)}</Card>
            <div className="grid gap-4 md:grid-cols-2">
              <Card className="p-6"><h3 className="display mb-3 text-lg">Returns</h3>{c.data.data.returns.length ? c.data.data.returns.map((r: any) => <p key={r.id} className="text-sm">{r.order_number} · <StatusBadge status={r.status} /></p>) : <p className="text-sm text-charcoal-400">None</p>}</Card>
              <Card className="p-6"><h3 className="display mb-3 text-lg">Tickets</h3>{c.data.data.tickets.length ? c.data.data.tickets.map((t: any) => <p key={t.id} className="text-sm">{t.subject} · <StatusBadge status={t.status} /></p>) : <p className="text-sm text-charcoal-400">None</p>}</Card>
            </div>
          </div>)}
      </div>
    </DashboardShell>);
}
