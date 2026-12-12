'use client';
import Link from 'next/link';
import { AlertTriangle, Boxes, Clock, PackageCheck, Truck } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { useApi } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Bars, Donut } from '@/components/charts';
import { Badge, Card, EmptyState, ErrorState, KpiCard, Skeleton } from '@/components/ui';

/** Isometric stack visual: each warehouse's on-hand vs reserved as 3D-ish bars (CSS transforms). */
function StockTowers({ data }: { data: any[] }) {
  const max = Math.max(1, ...data.map((w) => w.on_hand));
  return (
    <div className="flex items-end justify-around gap-6 px-4 pt-6 [perspective:800px]" aria-label="Stock by warehouse">
      {data.map((w) => (
        <div key={w.code} className="flex flex-col items-center">
          <div className="relative w-20 [transform-style:preserve-3d] [transform:rotateX(12deg)_rotateY(-18deg)]" style={{ height: `${40 + (w.on_hand / max) * 150}px` }}>
            <div className="absolute inset-0 rounded-t-lg bg-gradient-to-t from-emerald-950 to-emerald-700 shadow-lift" />
            <div className="absolute inset-x-0 bottom-0 rounded-b-sm bg-gold-500/90" style={{ height: `${(w.reserved / Math.max(1, w.on_hand)) * 100}%` }} />
            <div className="absolute -top-2 left-0 right-0 h-4 rounded-[50%] bg-emerald-600/70" />
          </div>
          <p className="mt-3 text-sm font-semibold text-emerald-900">{w.code}</p>
          <p className="text-xs text-charcoal-400">{w.on_hand} on hand · <span className="text-gold-600">{w.reserved} reserved</span></p>
        </div>))}
    </div>);
}

export default function Warehouse() {
  const o = useApi(['wh-overview'], '/warehouse/overview'); const d = o.data?.data;
  return (
    <DashboardShell role={['WAREHOUSE', 'ADMIN']} title="Operations command centre" subtitle="Stock, reservations, fulfilment and shipments in real time">
      {o.isError ? <ErrorState error={o.error} retry={() => o.refetch()} /> : o.isPending ? <Skeleton className="h-64" /> : (<>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard accent label="Orders to fulfil" value={d.fulfilmentQueue.length} sub={`${d.fulfilmentQueue.reduce((a: number, x: any) => a + x.units_left, 0)} units to pick`} icon={<PackageCheck className="h-4 w-4" />} />
          <KpiCard label="Low-stock SKUs" value={d.lowStock.length} sub="at or below threshold" icon={<AlertTriangle className="h-4 w-4" />} />
          <KpiCard label="Pending reservations" value={d.reservations.active} sub={d.reservations.next_expiry ? `next expiry ${dateTime(d.reservations.next_expiry)}` : 'none waiting'} icon={<Clock className="h-4 w-4" />} />
          <KpiCard label="Units on hand" value={d.warehouses.reduce((a: number, w: any) => a + w.on_hand, 0)} sub={`${d.warehouses.length} fulfilment centres`} icon={<Boxes className="h-4 w-4" />} />
        </div>
        <div className="mt-6 grid gap-6 xl:grid-cols-3">
          <Card className="p-6"><p className="eyebrow">Capacity</p><h2 className="display text-xl">Stock by centre</h2><StockTowers data={d.warehouses} /></Card>
          <Card className="p-6 xl:col-span-2"><p className="eyebrow">14 days</p><h2 className="display text-xl">Units leaving stock per day</h2><Bars data={d.movementByDay} x="day" y="outbound" label="Units sold" moneyAxis={false} /></Card>
        </div>
        <div className="mt-6 grid gap-6 xl:grid-cols-3">
          <Card className="p-6 xl:col-span-2"><div className="flex items-center justify-between"><h2 className="display text-xl">Fulfilment queue</h2><Link href="/warehouse/fulfilment" className="text-sm font-semibold text-emerald-800">Open queue →</Link></div>
            {d.fulfilmentQueue.length ? <ul className="mt-4 divide-y divide-ivory-200">{d.fulfilmentQueue.slice(0, 6).map((q: any) => <li key={q.id} className="flex items-center justify-between py-2.5 text-sm"><span className="font-semibold">{q.order_number}</span><span className="text-charcoal-400">{q.units_left} units · paid {dateTime(q.paid_at)}</span><Badge tone={q.status === 'PAID' ? 'gold' : 'blue'}>{q.status.toLowerCase().replace('_', ' ')}</Badge></li>)}</ul> : <EmptyState title="Queue is clear" />}</Card>
          <Card className="p-6"><h2 className="display mb-4 text-xl">Shipments</h2>{d.shipmentsByStatus.length ? <Donut label="Shipments by status" nameKey="status" valueKey="n" data={d.shipmentsByStatus} /> : <EmptyState title="No shipments yet" icon={<Truck className="h-8 w-8" />} />}</Card>
        </div>
        <Card className="mt-6 p-6"><h2 className="display text-xl">Low-stock alerts</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{d.lowStock.map((s: any) => (
            <div key={s.sku + s.warehouse_code} className="rounded-xl border border-warning/30 bg-amber-50/50 p-3"><p className="font-mono text-xs">{s.sku}</p><p className="truncate text-sm font-semibold">{s.title}</p><p className="text-xs text-charcoal-400">{s.warehouse_code} · {s.available} available ({s.reserved} reserved)</p></div>))}</div></Card>
      </>)}
    </DashboardShell>);
}
