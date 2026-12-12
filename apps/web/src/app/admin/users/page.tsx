'use client';
import { useState } from 'react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, Input, Pagination, Select, Skeleton, StatusBadge, Table } from '@/components/ui';

export default function Page() {
  const { user } = useAuth(); const [page, setPage] = useState(1); const [q, setQ] = useState(''); const [role, setRole] = useState('');
  const u = useApi(['users', page, q, role], `/admin/users?page=${page}&pageSize=15${q ? `&q=${encodeURIComponent(q)}` : ''}${role ? `&role=${role}` : ''}`);
  const upd = useAction(({ id, body }: { id: string; body: any }) => api(`/admin/users/${id}`, { method: 'PATCH', body }), { success: 'User updated', invalidate: [['users']] });
  return (
    <DashboardShell role="ADMIN" title="Users" subtitle="Roles and access. Suspending a user revokes all their sessions.">
      <Card className="overflow-hidden"><div className="flex flex-wrap gap-3 border-b border-ivory-200 p-4"><Input aria-label="Search users" placeholder="Name or email" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="max-w-xs" />
        <Select aria-label="Role filter" value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }} className="max-w-[180px]"><option value="">All roles</option>{['CUSTOMER', 'SELLER', 'WAREHOUSE', 'SUPPORT', 'ADMIN'].map((r) => <option key={r}>{r}</option>)}</Select></div>
        {u.isPending ? <Skeleton className="m-4 h-48" /> : <Table head={['User', 'Role', 'Joined', 'Status', '']}>{u.data?.data.map((x: any) => (
          <tr key={x.id}><td className="px-4 py-3"><p className="font-semibold">{x.full_name}</p><p className="text-xs text-charcoal-400">{x.email}</p></td><td className="px-4 py-3"><Badge tone={x.role === 'ADMIN' ? 'gold' : 'gray'}>{x.role.toLowerCase()}</Badge></td>
            <td className="px-4 py-3 text-charcoal-400">{date(x.created_at)}</td><td className="px-4 py-3"><StatusBadge status={x.status} /></td>
            <td className="px-4 py-3 text-right">{x.id !== user?.id && <Button size="sm" variant="ghost" onClick={() => upd.mutate({ id: x.id, body: { status: x.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' } })}>{x.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}</Button>}</td></tr>))}</Table>}
        {u.data && <div className="pb-4"><Pagination page={page} totalPages={u.data.meta.totalPages} onPage={setPage} /></div>}</Card>
    </DashboardShell>);
}
