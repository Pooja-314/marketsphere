'use client';
import { useState } from 'react';
import Link from 'next/link';
import { ORDER_STATUSES } from '@marketsphere/shared';
import { useApi } from '@/lib/hooks';
import { dateTime, money } from '@/lib/format';
import { Card, ErrorState, Input, Pagination, Select, Skeleton, StatusBadge, Table } from '@/components/ui';

export function OrdersTable({ link }: { link?: (id: string) => string }) {
  const [page, setPage] = useState(1); const [status, setStatus] = useState(''); const [q, setQ] = useState('');
  const o = useApi(['orders-admin', page, status, q], `/orders?page=${page}&pageSize=15${status ? `&status=${status}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`);
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap gap-3 border-b border-ivory-200 p-4">
        <Input aria-label="Search order number" placeholder="Order number" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="max-w-[200px]" />
        <Select aria-label="Status filter" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="max-w-[220px]"><option value="">All statuses</option>{ORDER_STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ').toLowerCase()}</option>)}</Select>
      </div>
      {o.isError ? <ErrorState error={o.error} /> : o.isPending ? <Skeleton className="m-4 h-48" /> : (
        <Table head={['Order', 'Placed', 'Items', 'Total', 'Status']} empty={!o.data!.data.length}>
          {o.data!.data.map((r: any) => (
            <tr key={r.id} className="hover:bg-ivory/60"><td className="px-4 py-3 font-semibold text-emerald-900">{link ? <Link href={link(r.id)} className="hover:underline">{r.order_number}</Link> : r.order_number}</td>
              <td className="px-4 py-3 text-charcoal-400">{dateTime(r.created_at)}</td><td className="px-4 py-3">{r.item_count}</td><td className="px-4 py-3 font-semibold">{money(r.total_minor)}</td><td className="px-4 py-3"><StatusBadge status={r.status} /></td></tr>))}
        </Table>)}
      {o.data && <div className="pb-4"><Pagination page={page} totalPages={o.data.meta.totalPages} onPage={setPage} /></div>}
    </Card>);
}
