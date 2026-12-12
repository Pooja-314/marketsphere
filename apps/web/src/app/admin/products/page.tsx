'use client';
import { useState } from 'react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { money } from '@/lib/format';
import { Button, Card, Input, Pagination, Skeleton, Table } from '@/components/ui';

export default function Page() {
  const [page, setPage] = useState(1); const [q, setQ] = useState('');
  const p = useApi(['mod-products', page, q], `/products?page=${page}&pageSize=12${q ? `&q=${encodeURIComponent(q)}` : ''}`);
  const block = useAction((id: string) => api(`/admin/products/${id}/moderation`, { method: 'PATCH', body: { status: 'BLOCKED', reason: 'Policy review by admin' } }), { success: 'Product blocked and removed from storefront', invalidate: [['mod-products']] });
  return (
    <DashboardShell role="ADMIN" title="Product moderation" subtitle="Blocked products disappear from search immediately; every action is audited">
      <Card className="overflow-hidden"><div className="border-b border-ivory-200 p-4"><Input aria-label="Search products" placeholder="Search products" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="max-w-sm" /></div>
        {p.isPending ? <Skeleton className="m-4 h-48" /> : <Table head={['', 'Product', 'Seller', 'Price', 'Rating', '']}>{p.data?.data.map((x: any) => (
          <tr key={x.id}><td className="px-4 py-2"><img src={x.image_url} alt="" className="h-10 w-10 rounded-lg object-cover" /></td><td className="px-4 py-3 font-semibold">{x.title}</td><td className="px-4 py-3 text-charcoal-400">{x.seller_name}</td><td className="px-4 py-3">{money(x.price_minor)}</td><td className="px-4 py-3">{Number(x.rating_avg).toFixed(1)}</td>
            <td className="px-4 py-3 text-right"><Button size="sm" variant="outline" onClick={() => window.confirm(`Block “${x.title}”?`) && block.mutate(x.id)}>Block</Button></td></tr>))}</Table>}
        {p.data && <div className="pb-4"><Pagination page={page} totalPages={p.data.meta.totalPages} onPage={setPage} /></div>}</Card>
    </DashboardShell>);
}
