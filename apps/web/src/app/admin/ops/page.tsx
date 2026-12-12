'use client';
import { AlertTriangle, CheckCircle2, Power, RefreshCw, Wrench } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Badge, Button, Card, EmptyState, Skeleton } from '@/components/ui';

export default function Page() {
  const rec = useApi(['reconcile'], '/admin/ops/reconciliation'); const jobs = useApi(['failed-jobs'], '/admin/ops/failed-jobs'); const flags = useApi(['flags'], '/admin/feature-flags');
  const repair = useAction(() => api('/admin/ops/reconciliation/repair-reserved', { method: 'POST' }), { success: 'Reserved counts recomputed from active reservations', invalidate: [['reconcile']] });
  const retry = useAction((id: string) => api(`/admin/ops/failed-jobs/${id}/retry`, { method: 'POST' }), { success: 'Job re-queued', invalidate: [['failed-jobs']] });
  const flag = useAction(({ key, enabled }: { key: string; enabled: boolean }) => api(`/admin/feature-flags/${key}`, { method: 'PATCH', body: { enabled } }), { success: 'Feature flag updated', invalidate: [['flags']] });
  const issues = rec.data?.data.issues;
  return (
    <DashboardShell role="ADMIN" title="Operations" subtitle="Integrity checks, dead-letter recovery and AI kill switches" actions={<Button variant="outline" onClick={() => rec.refetch()}><RefreshCw className="h-4 w-4" />Re-check</Button>}>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card className="p-6"><h2 className="display text-xl">Data reconciliation</h2>
          {rec.isPending ? <Skeleton className="mt-4 h-32" /> : <>
            <div className={`mt-4 flex items-center gap-3 rounded-xl p-4 ${rec.data!.data.healthy ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-danger'}`}>{rec.data!.data.healthy ? <CheckCircle2 className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}<p className="font-semibold">{rec.data!.data.healthy ? 'All checks passing' : 'Issues found'}</p><span className="ml-auto text-xs opacity-70">{dateTime(rec.data!.data.checkedAt)}</span></div>
            <ul className="mt-4 space-y-2 text-sm">{Object.entries(issues).map(([k, v]: any) => { const n = Array.isArray(v) ? v.length : v; return <li key={k} className="flex justify-between"><span>{k.replace(/([A-Z])/g, ' $1').toLowerCase()}</span><Badge tone={n ? 'red' : 'green'}>{n}</Badge></li>; })}</ul>
            {issues.reservedDrift.length > 0 && <Button className="mt-4" variant="gold" loading={repair.isPending} onClick={() => repair.mutate()}><Wrench className="h-4 w-4" />Repair reserved counts</Button>}
          </>}</Card>
        <Card className="p-6"><h2 className="display flex items-center gap-2 text-xl"><Power className="h-5 w-5 text-gold-600" />Feature flags</h2><p className="text-xs text-charcoal-400">Disable AI capabilities instantly; checkout, orders and fulfilment are unaffected.</p>
          <ul className="mt-4 space-y-3">{flags.data?.data.map((f: any) => (
            <li key={f.key} className="flex items-center justify-between rounded-xl bg-ivory p-3"><div><p className="font-mono text-sm font-semibold">{f.key}</p><p className="text-xs text-charcoal-400">{f.note}</p></div>
              <button role="switch" aria-checked={f.enabled} aria-label={`Toggle ${f.key}`} onClick={() => flag.mutate({ key: f.key, enabled: !f.enabled })} className={`relative h-6 w-11 rounded-full transition ${f.enabled ? 'bg-emerald-800' : 'bg-charcoal-200'}`}><span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${f.enabled ? 'left-[22px]' : 'left-0.5'}`} /></button></li>))}</ul></Card>
      </div>
      <Card className="mt-6 p-6"><h2 className="display text-xl">Dead-letter queue</h2>
        <div className="mt-2 flex gap-2 text-xs">{jobs.data?.data.outbox.map((o: any) => <Badge key={o.status} tone={o.status === 'FAILED' ? 'red' : o.status === 'PENDING' ? 'amber' : 'green'}>outbox {o.status.toLowerCase()}: {o.n}</Badge>)}</div>
        {jobs.data?.data.failedJobs.length ? <ul className="mt-4 space-y-2">{jobs.data.data.failedJobs.map((j: any) => (
          <li key={j.id} className="flex items-center justify-between gap-3 rounded-xl bg-red-50/60 p-3 text-sm"><div><p className="font-semibold">{j.queue} · {j.name}</p><p className="text-xs text-charcoal-400">{j.error} · {j.attempts} attempts · {dateTime(j.failed_at)}</p></div><Button size="sm" variant="outline" onClick={() => retry.mutate(String(j.id))}>Retry</Button></li>))}</ul>
          : <EmptyState title="No failed jobs" body="Jobs that exhaust their retries are parked here for controlled replay." />}</Card>
    </DashboardShell>);
}
