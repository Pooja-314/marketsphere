'use client';
import { useState } from 'react';
import { api, newIdempotencyKey } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Badge, Button, Card, ErrorState, Input, Pagination, Select, Skeleton, Table } from '@/components/ui';

/** Shared by seller (own SKUs only — enforced by the API) and warehouse/admin (all SKUs). */
export function InventoryTable() {
  const [page, setPage] = useState(1); const [low, setLow] = useState(false); const [q, setQ] = useState('');
  const inv = useApi(['inventory', page, low, q], `/inventory?page=${page}&pageSize=15${low ? '&lowStock=true' : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`);
  const ledger = useApi(['ledger'], '/inventory/ledger?pageSize=12');
  const res = useApi(['reservations'], '/inventory/reservations?pageSize=12');
  const [adj, setAdj] = useState<{ variantId: string; warehouseId: string; sku: string } | null>(null);
  const [delta, setDelta] = useState(0); const [reason, setReason] = useState('RECEIPT');
  const adjust = useAction(() => api('/inventory/adjustments', { body: { variantId: adj!.variantId, warehouseId: adj!.warehouseId, delta, reason }, idempotencyKey: newIdempotencyKey() }),
    { success: 'Stock updated', invalidate: [['inventory'], ['ledger']] });
  return (
    <div className="space-y-6">
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-ivory-200 p-4">
          <Input aria-label="Search SKU or product" placeholder="Search SKU or product" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="max-w-xs" />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={low} onChange={(e) => { setLow(e.target.checked); setPage(1); }} className="accent-emerald-800" />Low stock only</label>
        </div>
        {inv.isError ? <ErrorState error={inv.error} /> : inv.isPending ? <Skeleton className="m-4 h-40" /> : (
          <Table head={['SKU', 'Product', 'Warehouse', 'On hand', 'Reserved', 'Available', '']} empty={!inv.data!.data.length}>
            {inv.data!.data.map((r: any) => (
              <tr key={r.variant_id + r.warehouse_id} className="hover:bg-ivory/60">
                <td className="px-4 py-3 font-mono text-xs">{r.sku}</td><td className="px-4 py-3">{r.title}<span className="text-charcoal-400"> · {r.variant_name}</span></td><td className="px-4 py-3">{r.warehouse_code}</td>
                <td className="px-4 py-3 tabular-nums">{r.on_hand}</td><td className="px-4 py-3 tabular-nums">{r.reserved}</td>
                <td className="px-4 py-3"><Badge tone={r.available <= 0 ? 'red' : r.low_stock ? 'amber' : 'green'}>{r.available}</Badge></td>
                <td className="px-4 py-3 text-right"><Button size="sm" variant="ghost" onClick={() => { setAdj({ variantId: r.variant_id, warehouseId: r.warehouse_id, sku: r.sku }); setDelta(0); }}>Adjust</Button></td>
              </tr>))}
          </Table>)}
        {inv.data && <div className="pb-4"><Pagination page={page} totalPages={inv.data.meta.totalPages} onPage={setPage} /></div>}
      </Card>
      {adj && (
        <Card className="flex flex-wrap items-end gap-3 p-5 animate-fadeUp">
          <p className="w-full text-sm font-semibold">Adjust <span className="font-mono">{adj.sku}</span></p>
          <div><label className="label" htmlFor="delta">Change (+/-)</label><Input id="delta" type="number" value={delta} onChange={(e) => setDelta(Number(e.target.value))} className="w-32" /></div>
          <div><label className="label" htmlFor="reason">Reason</label><Select id="reason" value={reason} onChange={(e) => setReason(e.target.value)} className="w-44"><option value="RECEIPT">Receipt</option><option value="ADJUSTMENT">Adjustment</option><option value="DAMAGE">Damage</option><option value="CYCLE_COUNT">Cycle count</option></Select></div>
          <Button loading={adjust.isPending} disabled={!delta} onClick={() => adjust.mutate(undefined, { onSuccess: () => setAdj(null) })}>Apply</Button><Button variant="ghost" onClick={() => setAdj(null)}>Cancel</Button>
          <p className="w-full text-xs text-charcoal-400">Stock can never drop below reserved units; every change is written to the immutable ledger.</p>
        </Card>)}
      <div className="grid gap-6 xl:grid-cols-2">
        <Card className="p-5"><h3 className="display mb-3 text-lg">Stock ledger</h3>
          <ul className="space-y-1.5 text-xs">{ledger.data?.data.map((l: any) => <li key={l.id} className="flex justify-between gap-2"><span><Badge tone={l.on_hand_delta > 0 ? 'green' : l.on_hand_delta < 0 ? 'red' : 'gray'}>{l.movement.toLowerCase()}</Badge> <span className="font-mono">{l.sku}</span> {l.warehouse_code}</span>
            <span className="tabular-nums text-charcoal-400">{l.on_hand_delta > 0 ? '+' : ''}{l.on_hand_delta} / res {l.reserved_delta > 0 ? '+' : ''}{l.reserved_delta} · {dateTime(l.created_at)}</span></li>)}</ul></Card>
        <Card className="p-5"><h3 className="display mb-3 text-lg">Active reservations</h3>
          {res.data?.data.length ? <ul className="space-y-1.5 text-xs">{res.data.data.map((r: any) => <li key={r.id} className="flex justify-between"><span className="font-mono">{r.sku}</span><span>{r.quantity} · {r.order_number} · expires {dateTime(r.expires_at)}</span></li>)}</ul> : <p className="text-sm text-charcoal-400">No unpaid reservations right now.</p>}</Card>
      </div>
    </div>);
}
