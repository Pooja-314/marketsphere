'use client';
import { useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { FileUp, Plus, Trash2 } from 'lucide-react';
import { productCreateSchema } from '@marketsphere/shared';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { money } from '@/lib/format';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, Select, Skeleton, StatusBadge, Table, Textarea } from '@/components/ui';

type Form = z.input<typeof productCreateSchema>;
export default function SellerProducts() {
  const list = useApi(['seller-products'], '/seller/products?pageSize=100');
  const cats = useApi(['categories'], '/categories');
  const feeds = useApi(['feeds'], '/seller/feeds');
  const [show, setShow] = useState(false);
  const f = useForm<Form>({ resolver: zodResolver(productCreateSchema), defaultValues: { variants: [{ sku: '', name: 'Default', priceMinor: 0, attributes: {} }] } });
  const vars = useFieldArray({ control: f.control, name: 'variants' });
  const create = useAction((v: Form) => api('/seller/products', { body: v }), { success: 'Product published', invalidate: [['seller-products']] });
  const status = useAction(({ id, s }: { id: string; s: string }) => api(`/seller/products/${id}`, { method: 'PATCH', body: { status: s } }), { success: 'Status updated', invalidate: [['seller-products']] });
  const [file, setFile] = useState<File | null>(null);
  const importFeed = useAction(() => { const fd = new FormData(); fd.append('file', file!); return api('/seller/feeds/import', { form: fd }); }, { success: 'Feed processed', invalidate: [['seller-products'], ['feeds']] });
  const e = f.formState.errors;
  return (
    <DashboardShell role="SELLER" title="Products" subtitle="Catalog, variants and bulk feeds" actions={<Button onClick={() => setShow(!show)}><Plus className="h-4 w-4" />New product</Button>}>
      {show && (
        <Card className="mb-6 p-6 animate-fadeUp">
          <form className="grid gap-4 md:grid-cols-2" noValidate onSubmit={f.handleSubmit((v) => create.mutate(v, { onSuccess: () => { f.reset(); setShow(false); } }))}>
            <Field label="Title" htmlFor="title" error={e.title?.message}><Input id="title" invalid={!!e.title} {...f.register('title')} /></Field>
            <Field label="Category" htmlFor="categorySlug" error={e.categorySlug?.message}><Select id="categorySlug" {...f.register('categorySlug')}><option value="">Choose…</option>{cats.data?.data.map((c: any) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</Select></Field>
            <Field label="Brand" htmlFor="brand"><Input id="brand" {...f.register('brand')} /></Field>
            <Field label="Image URL (https)" htmlFor="imageUrl" error={e.imageUrl?.message}><Input id="imageUrl" {...f.register('imageUrl', { setValueAs: (v) => v || undefined })} /></Field>
            <div className="md:col-span-2"><Field label="Description" htmlFor="description"><Textarea id="description" {...f.register('description')} /></Field></div>
            <div className="md:col-span-2"><p className="label">Variants / SKUs</p>
              {vars.fields.map((v, i) => (
                <div key={v.id} className="mb-2 grid grid-cols-[1fr_1fr_120px_40px] gap-2">
                  <Input aria-label="SKU" placeholder="SKU (A-Z 0-9 -)" invalid={!!e.variants?.[i]?.sku} {...f.register(`variants.${i}.sku`)} />
                  <Input aria-label="Variant name" placeholder="Name" {...f.register(`variants.${i}.name`)} />
                  <Input aria-label="Price in cents" type="number" placeholder="Price (cents)" invalid={!!e.variants?.[i]?.priceMinor} {...f.register(`variants.${i}.priceMinor`, { valueAsNumber: true })} />
                  <button type="button" aria-label="Remove variant" className="rounded-lg text-charcoal-400 hover:text-danger disabled:opacity-30" disabled={vars.fields.length === 1} onClick={() => vars.remove(i)}><Trash2 className="mx-auto h-4 w-4" /></button>
                  {e.variants?.[i] && <p className="col-span-4 text-xs text-danger">{e.variants[i]?.sku?.message ?? e.variants[i]?.priceMinor?.message}</p>}
                </div>))}
              <Button type="button" size="sm" variant="ghost" onClick={() => vars.append({ sku: '', name: '', priceMinor: 0, attributes: {} })}><Plus className="h-3.5 w-3.5" />Add variant</Button>
            </div>
            <div className="md:col-span-2 flex gap-2"><Button type="submit" loading={create.isPending}>Publish product</Button><Button type="button" variant="outline" onClick={() => setShow(false)}>Cancel</Button></div>
          </form>
        </Card>)}
      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
        <Card className="overflow-hidden">
          {list.isError ? <ErrorState error={list.error} /> : list.isPending ? <Skeleton className="m-4 h-48" /> : list.data!.data.length === 0 ? <EmptyState title="No products yet" body="Create your first product or import a feed." /> : (
            <Table head={['Product', 'Variants', 'Stock (on hand / reserved)', 'Status', '']}>
              {list.data!.data.map((p: any) => (
                <tr key={p.id} className="hover:bg-ivory/60"><td className="px-4 py-3"><p className="font-semibold">{p.title}</p><p className="text-xs text-charcoal-400">{p.category_name}</p></td>
                  <td className="px-4 py-3 text-xs">{p.variants?.map((v: any) => <div key={v.id}><span className="font-mono">{v.sku}</span> · {money(v.priceMinor)}</div>)}</td>
                  <td className="px-4 py-3 text-xs tabular-nums">{p.variants?.map((v: any) => <div key={v.id}>{v.onHand} / {v.reserved}</div>)}</td>
                  <td className="px-4 py-3"><StatusBadge status={p.status} /></td>
                  <td className="px-4 py-3 text-right">{p.status !== 'BLOCKED' && <Button size="sm" variant="ghost" onClick={() => status.mutate({ id: p.id, s: p.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE' })}>{p.status === 'ACTIVE' ? 'Archive' : 'Activate'}</Button>}</td></tr>))}
            </Table>)}
        </Card>
        <Card className="h-fit p-6">
          <h2 className="display flex items-center gap-2 text-xl"><FileUp className="h-5 w-5 text-gold-600" />Bulk feed import</h2>
          <p className="mt-1 text-xs text-charcoal-400">CSV or JSON (sku,title,category,price,…). Validated and normalised by the Python feed engine; invalid rows are reported, never imported.</p>
          <input type="file" accept=".csv,.json" className="mt-4 text-sm" aria-label="Feed file" onChange={(ev) => setFile(ev.target.files?.[0] ?? null)} />
          <Button className="mt-3 w-full" disabled={!file} loading={importFeed.isPending} onClick={() => importFeed.mutate()}>Validate & import</Button>
          <ul className="mt-5 space-y-2">{feeds.data?.data.map((b: any) => (
            <li key={b.id} className="rounded-xl bg-ivory px-3 py-2.5 text-xs"><div className="flex items-center justify-between"><span className="font-semibold">{b.file_name}</span><Badge tone={b.status === 'COMPLETED' ? 'green' : b.status === 'PARTIAL' ? 'amber' : 'red'}>{b.status.toLowerCase()}</Badge></div>
              <p className="mt-1 text-charcoal-400">{b.valid_rows}/{b.total_rows} valid · {b.created_products} created · {b.updated_variants} price updates</p>
              {b.errors.slice(0, 3).map((er: any, i: number) => <p key={i} className="text-danger">Row {er.row}: {er.message}</p>)}</li>))}</ul>
        </Card>
      </div>
    </DashboardShell>);
}
