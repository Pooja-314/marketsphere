'use client';
import { Boxes, CircleDollarSign, Package, Receipt, Wallet } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { useApi } from '@/lib/hooks';
import { compactMoney, money } from '@/lib/format';
import { Bars, Donut, RevenueChart } from '@/components/charts';
import { Card, EmptyState, ErrorState, KpiCard, Skeleton } from '@/components/ui';

export default function SellerHome() {
  const a = useApi(['seller-analytics'], '/seller/analytics');
  const d = a.data?.data;
  return (
    <DashboardShell role="SELLER" title="Business overview" subtitle="Live figures from captured orders and your inventory">
      {a.isError ? <ErrorState error={a.error} retry={() => a.refetch()} /> : a.isPending ? <div className="grid gap-4 md:grid-cols-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-32" />)}</div> : (<>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard accent label="Gross sales" value={compactMoney(d.kpis.gross_minor)} sub={`${d.kpis.orders} orders`} icon={<CircleDollarSign className="h-4 w-4" />} />
          <KpiCard label="Net earnings" value={compactMoney(d.kpis.net_minor)} sub={`after ${money(d.kpis.commission_minor)} commission`} icon={<Wallet className="h-4 w-4" />} />
          <KpiCard label="Awaiting settlement" value={compactMoney(d.kpis.unsettled_minor)} sub="paid out at next settlement run" icon={<Receipt className="h-4 w-4" />} />
          <KpiCard label="Live products" value={d.kpis.products} sub={`${d.inventoryHealth.reserved_units} units reserved`} icon={<Package className="h-4 w-4" />} />
        </div>
        <div className="mt-6 grid gap-6 xl:grid-cols-3">
          <Card className="p-6 xl:col-span-2"><p className="eyebrow">Last 30 days</p><h2 className="display text-xl">Revenue trend</h2><RevenueChart data={d.revenueByDay} /></Card>
          <Card className="p-6"><p className="eyebrow">Inventory health</p><h2 className="display mb-4 text-xl">Stock status</h2>
            <Donut label="Inventory health" nameKey="name" valueKey="value" data={[{ name: 'Healthy', value: d.inventoryHealth.healthy }, { name: 'Low stock', value: d.inventoryHealth.low }, { name: 'Out of stock', value: d.inventoryHealth.out_of_stock }]} /></Card>
        </div>
        <div className="mt-6 grid gap-6 xl:grid-cols-2">
          <Card className="p-6"><p className="eyebrow">Top performers</p><h2 className="display text-xl">Product revenue</h2>{d.topProducts.length ? <Bars horizontal data={d.topProducts} x="title" y="revenue_minor" label="Revenue" /> : <EmptyState title="No sales yet" icon={<Boxes className="h-8 w-8" />} />}</Card>
          <Card className="p-6"><p className="eyebrow">Pipeline</p><h2 className="display mb-4 text-xl">Orders by status</h2>{d.ordersByStatus.length ? <Donut label="Orders by status" nameKey="status" valueKey="n" data={d.ordersByStatus} /> : <EmptyState title="No orders yet" />}</Card>
        </div>
      </>)}
    </DashboardShell>);
}
