'use client';
import Link from 'next/link';
import { Clock, LifeBuoy, RotateCcw, Sparkles, Wallet } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { useApi } from '@/lib/hooks';
import { compactMoney, dateTime, money } from '@/lib/format';
import { Donut } from '@/components/charts';
import { Card, ErrorState, KpiCard, Skeleton, StatusBadge } from '@/components/ui';

export default function Support() {
  const o = useApi(['support-overview'], '/support/overview'); const d = o.data?.data;
  return (
    <DashboardShell role={['SUPPORT', 'ADMIN']} title="Customer operations" subtitle="Tickets, returns, refunds and AI approvals">
      {o.isError ? <ErrorState error={o.error} /> : o.isPending ? <Skeleton className="h-64" /> : (<>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <KpiCard accent label="Open tickets" value={d.kpis.open_tickets} sub={`${d.kpis.resolved_7d} resolved this week`} icon={<LifeBuoy className="h-4 w-4" />} />
          <KpiCard label="Open returns" value={d.kpis.open_returns} icon={<RotateCcw className="h-4 w-4" />} />
          <KpiCard label="Refunds · 30d" value={compactMoney(d.kpis.refunds_30d_minor)} icon={<Wallet className="h-4 w-4" />} />
          <KpiCard label="Avg resolution" value={d.kpis.resolved_7d || d.kpis.avg_resolution_hours ? `${d.kpis.avg_resolution_hours}h` : '—'} sub="ticket open → resolved" icon={<Clock className="h-4 w-4" />} />
          <KpiCard label="AI approvals" value={d.kpis.pending_ai_approvals} sub="awaiting a second approver" icon={<Sparkles className="h-4 w-4" />} />
        </div>
        <div className="mt-6 grid gap-6 xl:grid-cols-2">
          <Card className="p-6"><div className="mb-4 flex items-center justify-between"><h2 className="display text-xl">Returns pipeline</h2><Link href="/support/returns" className="text-sm font-semibold text-emerald-800">Work the queue →</Link></div>
            <Donut label="Returns by status" nameKey="status" valueKey="n" data={d.returnsByStatus} /></Card>
          <Card className="p-6"><h2 className="display text-xl">Recent customer activity</h2>
            <ul className="mt-4 divide-y divide-ivory-200">{d.recentOrders.map((r: any) => <li key={r.order_number} className="flex items-center justify-between gap-3 py-2.5 text-sm"><span className="font-semibold">{r.order_number}</span><span className="flex-1 truncate text-charcoal-400">{r.full_name} · {dateTime(r.created_at)}</span><span>{money(r.total_minor)}</span><StatusBadge status={r.status} /></li>)}</ul></Card>
        </div>
      </>)}
    </DashboardShell>);
}
