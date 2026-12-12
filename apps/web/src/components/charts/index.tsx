'use client';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { compactMoney, money, shortDay } from '@/lib/format';

/** One visualisation system: emerald for primary series, gold for secondary, muted greys for context. */
export const PALETTE = ['#064E3B', '#D6B56D', '#127A5C', '#B8954A', '#84918A', '#0B3D2E', '#E8D3A2', '#C9D0CB'];
const tip = { contentStyle: { borderRadius: 12, border: '1px solid #EFEBE0', boxShadow: '0 12px 32px -16px rgba(6,78,59,.35)', fontSize: 12 }, labelStyle: { fontWeight: 700, color: '#0B3D2E' } };

export function RevenueChart({ data, keyA = 'revenue_minor', keyB, labelA = 'Revenue', labelB }: { data: any[]; keyA?: string; keyB?: string; labelA?: string; labelB?: string }) {
  return (
    <div className="h-64" role="img" aria-label={`${labelA} by day`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
          <defs>
            <linearGradient id="gA" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#064E3B" stopOpacity={0.32} /><stop offset="100%" stopColor="#064E3B" stopOpacity={0} /></linearGradient>
            <linearGradient id="gB" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#D6B56D" stopOpacity={0.4} /><stop offset="100%" stopColor="#D6B56D" stopOpacity={0} /></linearGradient>
          </defs>
          <CartesianGrid stroke="#EFEBE0" vertical={false} />
          <XAxis dataKey="day" tickFormatter={shortDay} tick={{ fontSize: 11, fill: '#84918A' }} axisLine={false} tickLine={false} minTickGap={24} />
          <YAxis tickFormatter={(v) => compactMoney(v)} tick={{ fontSize: 11, fill: '#84918A' }} axisLine={false} tickLine={false} width={64} />
          <Tooltip {...tip} labelFormatter={(l) => shortDay(String(l))} formatter={(v: number, n) => [money(v), n === keyA ? labelA : labelB]} />
          <Area type="monotone" dataKey={keyA} stroke="#064E3B" strokeWidth={2.2} fill="url(#gA)" />
          {keyB && <Area type="monotone" dataKey={keyB} stroke="#B8954A" strokeWidth={1.8} fill="url(#gB)" />}
        </AreaChart>
      </ResponsiveContainer>
    </div>);
}

export function Bars({ data, x, y, label, moneyAxis = true, horizontal = false }: { data: any[]; x: string; y: string; label: string; moneyAxis?: boolean; horizontal?: boolean }) {
  // Ranked (horizontal) bars highlight the leaders; time series use one consistent colour.
  const fmt = (v: number) => (moneyAxis ? compactMoney(v) : String(v));
  return (
    <div className="h-64" role="img" aria-label={label}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout={horizontal ? 'vertical' : 'horizontal'} margin={{ top: 8, right: 12, left: horizontal ? 8 : -12, bottom: 0 }}>
          <CartesianGrid stroke="#EFEBE0" vertical={horizontal} horizontal={!horizontal} />
          {/* Recharts discovers axes only as direct children — no fragments. */}
          {horizontal && <XAxis type="number" tickFormatter={fmt} tick={{ fontSize: 11, fill: '#84918A' }} axisLine={false} tickLine={false} />}
          {horizontal && <YAxis type="category" dataKey={x} width={150} tick={{ fontSize: 11, fill: '#202923' }} axisLine={false} tickLine={false} />}
          {!horizontal && <XAxis dataKey={x} tick={{ fontSize: 11, fill: '#84918A' }} axisLine={false} tickLine={false} tickFormatter={(v) => (String(v).match(/^\d{4}-/) ? shortDay(v) : v)} />}
          {!horizontal && <YAxis tickFormatter={fmt} tick={{ fontSize: 11, fill: '#84918A' }} axisLine={false} tickLine={false} width={56} allowDecimals={false} />}
          <Tooltip {...tip} formatter={(v: number) => [moneyAxis ? money(v) : v, label]} cursor={{ fill: 'rgba(214,181,109,.12)' }} />
          <Bar dataKey={y} radius={horizontal ? [0, 6, 6, 0] : [6, 6, 0, 0]} maxBarSize={36}>
            {data.map((_, i) => <Cell key={i} fill={!horizontal ? '#127A5C' : i === 0 ? '#064E3B' : i === 1 ? '#127A5C' : '#D6B56D'} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>);
}

export function Donut({ data, nameKey, valueKey, label }: { data: any[]; nameKey: string; valueKey: string; label: string }) {
  const total = data.reduce((a, d) => a + Number(d[valueKey]), 0);
  if (total === 0) return (
    <div className="flex h-48 flex-col items-center justify-center gap-3 text-center" role="img" aria-label={`${label}: no data yet`}>
      <div className="h-24 w-24 rounded-full border-[14px] border-ivory-200" /><p className="text-sm text-charcoal-400">Nothing to show yet</p>
    </div>);
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row">
      <div className="relative h-48 w-48 shrink-0" role="img" aria-label={label}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart><Pie data={data} dataKey={valueKey} nameKey={nameKey} innerRadius={58} outerRadius={84} paddingAngle={2} stroke="none">
            {data.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}</Pie><Tooltip {...tip} /></PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center"><div><p className="font-display text-2xl text-emerald-900">{total}</p><p className="text-[10px] uppercase tracking-wider text-charcoal-400">total</p></div></div>
      </div>
      <ul className="w-full space-y-1.5 text-sm">
        {data.map((d, i) => (
          <li key={d[nameKey]} className="flex items-center justify-between gap-3"><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: PALETTE[i % PALETTE.length] }} />{String(d[nameKey]).replace(/_/g, ' ').toLowerCase()}</span>
            <span className="font-semibold tabular-nums text-charcoal-700">{d[valueKey]}</span></li>))}
      </ul>
    </div>);
}
