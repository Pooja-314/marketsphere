'use client';
import { useState } from 'react';
import { ShieldCheck, Sparkles } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { AssistantPanel } from '@/components/store/Assistant';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { dateTime, titleCase } from '@/lib/format';
import { Badge, Button, Card, EmptyState, Input, StatusBadge } from '@/components/ui';

export default function Page() {
  const [order, setOrder] = useState(''); const [run, setRun] = useState<any>(null);
  const approvals = useApi(['ai-approvals'], '/ai/approvals');
  const start = useAction(() => api('/ai/agent/runs', { body: { goal: `Please process the refund for ${order}`, orderNumber: order } }).then((r) => setRun(r.data)), { invalidate: [['ai-approvals']] });
  const decide = useAction(({ runId, approvalId, decision }: any) => api(`/ai/agent/runs/${runId}/confirm`, { body: { approvalId, decision } }), { success: 'Decision recorded and audited', invalidate: [['ai-approvals']] });
  return (
    <DashboardShell role={['SUPPORT', 'ADMIN']} title="AI copilot" subtitle="Grounded answers for agents; refund proposals require a second approver">
      <div className="grid gap-6 xl:grid-cols-[1fr_420px]">
        <div className="space-y-6">
          <Card className="p-6">
            <h2 className="display flex items-center gap-2 text-xl"><Sparkles className="h-5 w-5 text-gold-600" />Refund resolution agent</h2>
            <p className="mt-1 text-sm text-charcoal-400">The agent verifies the order and the return state through the same APIs you use, then proposes a refund. A <strong>different</strong> staff member must approve it.</p>
            <div className="mt-4 flex gap-2"><Input aria-label="Order number" placeholder="MS-100013" value={order} onChange={(e) => setOrder(e.target.value.toUpperCase())} className="max-w-[200px]" /><Button loading={start.isPending} disabled={!/^MS-\d{6}$/.test(order)} onClick={() => start.mutate()}>Run agent</Button></div>
            {run && <div className="mt-4 rounded-xl bg-ivory p-4 text-sm"><div className="flex items-center gap-2"><StatusBadge status={run.state} /><span className="text-xs text-charcoal-400">{run.toolCalls.map((t: any) => titleCase(t.tool)).join(' → ')}</span></div><p className="mt-2">{run.summary}</p></div>}
          </Card>
          <Card className="p-6"><h2 className="display flex items-center gap-2 text-xl"><ShieldCheck className="h-5 w-5 text-gold-600" />Approvals queue</h2>
            {approvals.data?.data?.length ? <ul className="mt-4 space-y-3">{approvals.data.data.map((a: any) => (
              <li key={a.id} className="rounded-xl border border-gold-500/30 bg-gold-100/30 p-4"><div className="flex items-center justify-between"><p className="font-semibold">{titleCase(a.action)}</p><Badge tone="gold">{a.risk_level.toLowerCase()}</Badge></div>
                <p className="mt-1 text-sm">{a.rationale}</p><p className="mt-1 text-xs text-charcoal-400">Requested by a {a.user_role.toLowerCase()} · {dateTime(a.created_at)}</p>
                <div className="mt-3 flex gap-2"><Button size="sm" onClick={() => decide.mutate({ runId: a.execution_id, approvalId: a.id, decision: 'APPROVE' })}>Approve & execute</Button><Button size="sm" variant="outline" onClick={() => decide.mutate({ runId: a.execution_id, approvalId: a.id, decision: 'REJECT' })}>Reject</Button></div></li>))}</ul>
              : <EmptyState title="No pending approvals" body="Financial actions proposed by the agent wait here for a second approver." />}</Card>
        </div>
        <div className="h-[640px] overflow-hidden rounded-2xl shadow-lift ring-1 ring-black/5"><AssistantPanel compact /></div>
      </div>
    </DashboardShell>);
}
