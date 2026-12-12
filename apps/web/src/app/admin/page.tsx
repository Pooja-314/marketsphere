'use client';
import Link from 'next/link';
import { Activity, AlertTriangle, CheckCircle2, CircleDollarSign, Coins, ShoppingBag, Store, Users } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { useApi } from '@/lib/hooks';
import { compactMoney, money } from '@/lib/format';
import { Bars, Donut, RevenueChart } from '@/components/charts';
import { Card, ErrorState, KpiCard, Skeleton } from '@/components/ui';

export default function Admin() {
  const o = useApi(['admin-overview'], '/admin/analytics/overview'); const d = o.data?.data;
  const alerts = d ? [
    [d.alerts.pending_applications, 'seller applications awaiting review', '/admin/sellers'], [d.alerts.open_disputes, 'open disputes', '/support/tickets'],
    [d.alerts.low_stock_skus, 'low-stock SKUs', '/warehouse/inventory'], [d.alerts.failed_jobs, 'dead-lettered jobs', '/admin/ops'],
    [d.alerts.stuck_outbox, 'stuck outbox events', '/admin/ops'], [d.alerts.pending_returns, 'returns awaiting review', '/support/returns']].filter(([n]) => Number(n) > 0) : [];
  return (
    <DashboardShell role="ADMIN" title="Marketplace control centre" subtitle="GMV, growth, commission and platform health — all live">
      {o.isError ? <ErrorState error={o.error} retry={() => o.refetch()} /> : o.isPending ? <div className="grid gap-4 md:grid-cols-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-32" />)}</div> : (<>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard accent label="Gross merchandise value" value={compactMoney(d.kpis.gmv_minor)} sub={`AOV ${money(d.kpis.aov_minor)}`} icon={<CircleDollarSign className="h-4 w-4" />} />
          <KpiCard label="Paid orders" value={d.kpis.paid_orders} sub={`${d.kpis.all_orders} total incl. unpaid/cancelled`} icon={<ShoppingBag className="h-4 w-4" />} />
          <KpiCard label="Commission earned" value={compactMoney(d.kpis.commission_minor)} sub={`${compactMoney(d.kpis.refunds_minor)} refunded`} icon={<Coins className="h-4 w-4" />} />
          <KpiCard label="Customers" value={d.kpis.customers} sub={`+${d.kpis.new_customers_30d} in 30 days · ${d.kpis.active_sellers} active sellers`} icon={<Users className="h-4 w-4" />} />
        </div>
        <div className="mt-6 grid gap-6 xl:grid-cols-3">
          <Card className="p-6 xl:col-span-2"><p className="eyebrow">30 days</p><h2 className="display text-xl">Revenue & commission</h2><RevenueChart data={d.revenueByDay} keyB="commission_minor" labelB="Commission" />
            <div className="mt-2 flex gap-5 text-xs text-charcoal-400"><span className="flex items-center gap-1.5"><span className="h-2 w-4 rounded bg-emerald-800" />Revenue</span><span className="flex items-center gap-1.5"><span className="h-2 w-4 rounded bg-gold-500" />Commission</span></div></Card>
          <Card className="p-6"><p className="eyebrow">Health</p><h2 className="display mb-4 text-xl">Marketplace health</h2>
            <div className={`flex items-center gap-3 rounded-xl p-4 ${d.health.reconciliationHealthy ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-danger'}`}>
              {d.health.reconciliationHealthy ? <CheckCircle2 className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
              <div><p className="font-semibold">{d.health.reconciliationHealthy ? 'Inventory & payments reconcile' : 'Integrity issues detected'}</p><p className="text-xs opacity-80">stock ledger · reservations · payments</p></div></div>
            <div className="mt-4 rounded-xl bg-ivory p-4 text-sm"><p className="flex items-center gap-2 font-semibold"><Activity className="h-4 w-4 text-gold-600" />AI · last 24h</p>
              <p className="mt-1 text-xs text-charcoal-400">{d.ai.requests} requests · {d.ai.degraded} degraded/refused · {d.ai.avg_latency_ms} ms avg · {d.ai.tokens} tokens</p></div>
            <ul className="mt-4 space-y-2">{alerts.length ? alerts.map(([n, t, h]: any) => <li key={t}><Link href={h} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-ivory"><span className="grid h-6 min-w-6 place-items-center rounded-full bg-warning/15 px-1.5 text-xs font-bold text-amber-700">{n}</span>{t}</Link></li>) : <li className="text-sm text-charcoal-400">No operational alerts.</li>}</ul>
          </Card>
        </div>
        <div className="mt-6 grid gap-6 xl:grid-cols-3">
          <Card className="p-6"><h2 className="display text-xl">Customer acquisition</h2><Bars data={d.customersByDay} x="day" y="signups" label="New customers" moneyAxis={false} /></Card>
          <Card className="p-6"><h2 className="display text-xl">Category performance</h2><Bars horizontal data={d.topCategories} x="name" y="revenue_minor" label="Revenue" /></Card>
          <Card className="p-6"><h2 className="display mb-4 text-xl">Order status</h2><Donut label="Orders by status" nameKey="status" valueKey="n" data={d.ordersByStatus} /></Card>
        </div>
        <Card className="mt-6 p-6"><h2 className="display flex items-center gap-2 text-xl"><Store className="h-5 w-5 text-gold-600" />Seller performance</h2><Bars horizontal data={d.topSellers} x="name" y="revenue_minor" label="Seller revenue" /></Card>
      </>)}
    </DashboardShell>);
}
