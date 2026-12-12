import clsx from 'clsx';
import { Check, CreditCard, PackageCheck, Truck, Home } from 'lucide-react';
const STEPS = [{ key: 'PENDING_PAYMENT', label: 'Placed', icon: CreditCard }, { key: 'PAID', label: 'Paid', icon: Check }, { key: 'PROCESSING', label: 'Packing', icon: PackageCheck },
  { key: 'SHIPPED', label: 'Shipped', icon: Truck }, { key: 'DELIVERED', label: 'Delivered', icon: Home }];
const RANK: Record<string, number> = { PENDING_PAYMENT: 0, PAID: 1, PROCESSING: 2, PARTIALLY_SHIPPED: 2.5, SHIPPED: 3, DELIVERED: 4, RETURN_REQUESTED: 4, PARTIALLY_REFUNDED: 4, REFUNDED: 4 };
/** Order tracking visualisation driven by order_status_history from the API. */
export function OrderTimeline({ status, history }: { status: string; history: { to_status: string; created_at: string }[] }) {
  if (status === 'CANCELLED') return <p className="rounded-xl bg-ivory-200 px-4 py-3 text-sm">This order was cancelled — reserved items were released.</p>;
  const rank = RANK[status] ?? 0;
  const when = (k: string) => history.find((h) => h.to_status === k)?.created_at;
  return (
    <ol className="relative grid grid-cols-5 gap-2" aria-label="Order progress">
      <div className="absolute left-[10%] right-[10%] top-5 h-0.5 bg-ivory-200" aria-hidden><div className="h-full bg-gradient-to-r from-emerald-800 to-gold-500 transition-all duration-700" style={{ width: `${Math.min(100, (rank / 4) * 100)}%` }} /></div>
      {STEPS.map((s, i) => { const done = rank >= i; const t = when(s.key);
        return (<li key={s.key} className="relative flex flex-col items-center text-center" aria-current={Math.floor(rank) === i ? 'step' : undefined}>
          <span className={clsx('z-10 grid h-10 w-10 place-items-center rounded-full ring-4 ring-ivory transition', done ? 'bg-emerald-800 text-gold-300 shadow-lift' : 'bg-white text-charcoal-400 shadow-soft')}><s.icon className="h-4 w-4" /></span>
          <span className={clsx('mt-2 text-xs font-semibold', done ? 'text-emerald-900' : 'text-charcoal-400')}>{s.label}</span>
          {t && <span className="text-[10px] text-charcoal-400">{new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>}
        </li>); })}
    </ol>);
}
