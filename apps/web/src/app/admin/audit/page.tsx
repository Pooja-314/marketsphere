'use client';
import { useState } from 'react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { useApi } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Badge, Button, Card, Input, Skeleton, Table } from '@/components/ui';

export default function Page() {
  const [action, setAction] = useState(''); const [page, setPage] = useState(1);
  const a = useApi(['audit', action, page], `/admin/audit-logs?pageSize=25&page=${page}${action ? `&action=${encodeURIComponent(action)}` : ''}`);
  return (
    <DashboardShell role="ADMIN" title="Audit log" subtitle="Who did what, when — with request IDs for tracing">
      <Card className="overflow-hidden"><div className="flex gap-3 border-b border-ivory-200 p-4"><Input aria-label="Filter by action prefix" placeholder="Action prefix e.g. refund, auth, product" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} className="max-w-sm" /></div>
        {a.isPending ? <Skeleton className="m-4 h-64" /> : <Table head={['When', 'Actor', 'Action', 'Entity', 'Request ID', 'Details']} empty={!a.data?.data.length}>{a.data?.data.map((x: any) => (
          <tr key={x.id} className="align-top"><td className="whitespace-nowrap px-4 py-3 text-charcoal-400">{dateTime(x.created_at)}</td><td className="px-4 py-3">{x.actor_email ?? <Badge>system</Badge>}<p className="text-[10px] uppercase text-charcoal-400">{x.actor_role}</p></td>
            <td className="px-4 py-3"><Badge tone={x.action.includes('fail') || x.action.includes('reuse') ? 'red' : 'green'}>{x.action}</Badge></td><td className="px-4 py-3 text-xs">{x.entity_type}<p className="font-mono text-[10px] text-charcoal-400">{x.entity_id?.slice(0, 13)}</p></td>
            <td className="px-4 py-3 font-mono text-[10px] text-charcoal-400">{x.request_id?.slice(0, 13)}</td><td className="max-w-[260px] truncate px-4 py-3 font-mono text-[11px] text-charcoal-400">{JSON.stringify(x.metadata)}</td></tr>))}</Table>}
        <div className="flex justify-center gap-2 p-4"><Button size="sm" variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</Button><Button size="sm" variant="outline" disabled={(a.data?.data.length ?? 0) < 25} onClick={() => setPage(page + 1)}>Older</Button></div></Card>
    </DashboardShell>);
}
