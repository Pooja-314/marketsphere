'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Bell, Store, Upload } from 'lucide-react';
import { sellerApplicationSchema } from '@marketsphere/shared';
import { api, ApiError } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useAuth, homeFor } from '@/lib/auth';
import { RequireRole } from '@/components/layout/RequireRole';
import { useToast } from '@/components/ui/toast';
import { Button, Card, Field, Input, StatusBadge, Textarea } from '@/components/ui';

function Account() {
  const { user } = useAuth(); const toast = useToast(); const qc = useQueryClient();
  const notes = useQuery({ queryKey: ['notifications'], queryFn: () => api('/notifications').then((r) => r.data) });
  const apps = useQuery({ queryKey: ['my-apps'], queryFn: () => api('/seller-applications/mine').then((r) => r.data), enabled: user?.role === 'CUSTOMER' });
  const f = useForm<z.input<typeof sellerApplicationSchema>>({ resolver: zodResolver(sellerApplicationSchema) });
  const apply = useMutation({ mutationFn: (v: any) => api('/seller-applications', { body: v }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['my-apps'] }); toast('success', 'Application submitted'); f.reset(); }, onError: (e) => toast('error', (e as ApiError).message) });
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({ mutationFn: (appId: string) => { const fd = new FormData(); fd.append('file', file!); return api(`/seller-applications/${appId}/documents`, { form: fd }); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['my-apps'] }); setFile(null); toast('success', 'Document uploaded'); }, onError: (e) => toast('error', (e as ApiError).message) });
  const pending = apps.data?.find((a: any) => a.status === 'PENDING');
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
      <div className="space-y-6">
        <Card className="p-6"><p className="eyebrow">Profile</p><h2 className="display mt-1 text-2xl">{user?.fullName}</h2><p className="text-sm text-charcoal-400">{user?.email} · {user?.role.toLowerCase()}</p>
          {user && user.role !== 'CUSTOMER' && <Link href={homeFor(user.role)} className="mt-4 inline-block text-sm font-semibold text-emerald-800">Open your dashboard →</Link>}</Card>
        {user?.role === 'CUSTOMER' && (
          <Card className="p-6">
            <h2 className="display flex items-center gap-2 text-2xl"><Store className="h-5 w-5 text-gold-600" />Sell on MarketSphere</h2>
            {apps.data?.map((a: any) => <p key={a.id} className="mt-3 text-sm">{a.business_name} · <StatusBadge status={a.status} /> · {a.documents} document(s){a.review_note && ` · “${a.review_note}”`}</p>)}
            {pending ? (
              <div className="mt-4 rounded-xl bg-ivory p-4"><p className="label">Verification document (PDF, PNG or JPEG · max 5 MB)</p>
                <div className="flex flex-wrap items-center gap-3"><input type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="Verification document" className="text-sm" />
                  <Button size="sm" disabled={!file} loading={upload.isPending} onClick={() => upload.mutate(pending.id)}><Upload className="h-3.5 w-3.5" />Upload</Button></div></div>
            ) : (
              <form className="mt-4 grid gap-4 sm:grid-cols-2" onSubmit={f.handleSubmit((v) => apply.mutate(v))} noValidate>
                <Field label="Business name" htmlFor="businessName" error={f.formState.errors.businessName?.message}><Input id="businessName" {...f.register('businessName')} /></Field>
                <Field label="Tax ID" htmlFor="taxId" error={f.formState.errors.taxId?.message}><Input id="taxId" {...f.register('taxId')} /></Field>
                <Field label="Contact phone" htmlFor="contactPhone" error={f.formState.errors.contactPhone?.message}><Input id="contactPhone" {...f.register('contactPhone')} /></Field>
                <div className="sm:col-span-2"><Field label="What do you sell?" htmlFor="description"><Textarea id="description" {...f.register('description')} /></Field></div>
                <Button type="submit" loading={apply.isPending} className="w-fit">Submit application</Button>
              </form>)}
          </Card>)}
      </div>
      <Card className="h-fit p-6"><h2 className="display flex items-center gap-2 text-xl"><Bell className="h-5 w-5 text-gold-600" />Notifications</h2>
        <ul className="mt-4 space-y-3">{notes.data?.length ? notes.data.map((n: any) => <li key={n.id} className="rounded-xl bg-ivory px-3 py-2.5"><p className="text-sm font-semibold">{n.subject}</p><p className="text-xs text-charcoal-400">{dateTime(n.created_at)}</p></li>) : <li className="text-sm text-charcoal-400">You&apos;re all caught up.</li>}</ul>
      </Card>
    </div>);
}
export default function Page() { return <div className="mx-auto max-w-6xl px-6 py-10"><h1 className="display mb-8 text-4xl">Your account</h1><RequireRole roles={['CUSTOMER', 'SELLER', 'WAREHOUSE', 'SUPPORT', 'ADMIN']}><Account /></RequireRole></div>; }
