'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { api } from '@/lib/api';
import { date, money } from '@/lib/format';
import { RequireRole } from '@/components/layout/RequireRole';
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '@/components/ui';

function Orders() {
  const q = useQuery({ queryKey: ['orders'], queryFn: () => api('/orders?pageSize=50').then((r) => r.data) });
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (q.isPending) return <div className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-20" />)}</div>;
  if (!q.data.length) return <EmptyState title="No orders yet" body="When you place an order it will appear here with live tracking." action={<Link href="/products" className="font-semibold text-emerald-800">Browse the collection →</Link>} />;
  return (
    <ul className="space-y-3">{q.data.map((o: any) => (
      <li key={o.id}><Link href={`/orders/${o.id}`} className="card flex items-center gap-4 p-5 transition hover:shadow-lift">
        <div className="flex-1"><p className="font-semibold text-emerald-900">{o.order_number}</p><p className="text-xs text-charcoal-400">{date(o.created_at)} · {o.item_count} item{o.item_count > 1 ? 's' : ''}</p></div>
        <StatusBadge status={o.status} /><p className="w-24 text-right font-display text-lg text-emerald-900">{money(o.total_minor)}</p><ChevronRight className="h-4 w-4 text-charcoal-400" />
      </Link></li>))}</ul>);
}
export default function Page() { return <div className="mx-auto max-w-4xl px-6 py-10"><h1 className="display mb-8 text-4xl">Your orders</h1><RequireRole roles={['CUSTOMER']}><Orders /></RequireRole></div>; }
