'use client';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { useApi } from '@/lib/hooks';
import { date, money } from '@/lib/format';
import { Card, EmptyState, Skeleton, StatusBadge, Table } from '@/components/ui';

export default function Page() {
  const s = useApi(['settlements'], '/seller/settlements'); const c = useApi(['commissions'], '/seller/commissions');
  return (
    <DashboardShell role="SELLER" title="Commissions & settlements" subtitle="Commission is deducted per order line when payment is captured">
      <Card className="mb-6 overflow-hidden"><h2 className="display p-5 pb-0 text-xl">Settlements</h2>
        {s.isPending ? <Skeleton className="m-4 h-24" /> : s.data?.data.length ? (
          <Table head={['Period', 'Gross', 'Commission', 'Refunds', 'Net payout', 'Status']}>{s.data.data.map((x: any) => (
            <tr key={x.id}><td className="px-4 py-3">{date(x.period_start)} – {date(x.period_end)}</td><td className="px-4 py-3">{money(x.gross_minor)}</td><td className="px-4 py-3">−{money(x.commission_minor)}</td><td className="px-4 py-3">−{money(x.refunds_minor)}</td><td className="px-4 py-3 font-semibold text-emerald-900">{money(x.net_minor)}</td><td className="px-4 py-3"><StatusBadge status={x.status} /></td></tr>))}</Table>
        ) : <EmptyState title="No settlements yet" body="Settlements are created when the marketplace runs a settlement period." />}</Card>
      <Card className="overflow-hidden"><h2 className="display p-5 pb-0 text-xl">Commission lines</h2>
        <Table head={['Order', 'Item', 'Gross', 'Commission', 'Net', 'Reversed', 'Status']} empty={!c.data?.data.length}>{c.data?.data.map((x: any) => (
          <tr key={x.id}><td className="px-4 py-3 font-semibold">{x.order_number}</td><td className="px-4 py-3">{x.product_title}</td><td className="px-4 py-3">{money(x.gross_minor)}</td><td className="px-4 py-3">{money(x.commission_minor)}</td><td className="px-4 py-3">{money(x.net_minor)}</td><td className="px-4 py-3">{money(x.reversed_minor)}</td><td className="px-4 py-3"><StatusBadge status={x.status === 'SETTLED' ? 'COMPLETED' : 'PENDING'} /></td></tr>))}</Table>
      </Card>
    </DashboardShell>);
}
