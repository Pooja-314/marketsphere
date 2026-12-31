'use client';
import clsx from 'clsx';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { AlertTriangle, Loader2, PackageOpen } from 'lucide-react';
import { ApiError } from '@/lib/api';

type Variant = 'primary' | 'gold' | 'ghost' | 'outline' | 'danger';
const V: Record<Variant, string> = {
  primary: 'bg-emerald-800 text-white hover:bg-emerald-900 shadow-soft hover:shadow-lift',
  gold: 'bg-gold-500 text-emerald-950 hover:bg-gold-300 shadow-gold',
  ghost: 'text-emerald-800 hover:bg-emerald-50',
  outline: 'border border-charcoal-200 bg-white text-charcoal-700 hover:border-emerald-700 hover:text-emerald-800',
  danger: 'bg-danger text-white hover:brightness-95'
};
export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; size?: 'sm' | 'md' | 'lg' }>(
  ({ variant = 'primary', loading, size = 'md', className, children, disabled, ...p }, ref) => (
    <button ref={ref} {...p} disabled={disabled || loading} aria-busy={loading || undefined}
      className={clsx('inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-all duration-200 active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-55',
        { sm: 'px-3 py-1.5 text-xs', md: 'px-4 py-2.5 text-sm', lg: 'px-6 py-3.5 text-[15px]' }[size], V[variant], className)}>
      {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}{children}
    </button>));
Button.displayName = 'Button';

export const Card = ({ className, children, ...p }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) =>
  <div {...p} className={clsx('card', className)}>{children}</div>;

const TONES: Record<string, string> = {
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-800/15', gold: 'bg-gold-100 text-gold-600 ring-gold-500/30', red: 'bg-red-50 text-danger ring-danger/20',
  amber: 'bg-amber-50 text-amber-700 ring-amber-600/20', gray: 'bg-ivory-200 text-charcoal-700 ring-black/5', blue: 'bg-sky-50 text-sky-800 ring-sky-700/15'
};
const STATUS: Record<string, string> = {
  PENDING_PAYMENT: 'amber', PAID: 'gold', PROCESSING: 'blue', PARTIALLY_SHIPPED: 'blue', SHIPPED: 'blue', DELIVERED: 'green', CANCELLED: 'gray',
  RETURN_REQUESTED: 'amber', PARTIALLY_REFUNDED: 'gold', REFUNDED: 'gray', REQUESTED: 'amber', APPROVED: 'green', REJECTED: 'red', RECEIVED: 'blue',
  ACTIVE: 'green', DRAFT: 'gray', ARCHIVED: 'gray', BLOCKED: 'red', SUSPENDED: 'red', OPEN: 'amber', RESOLVED: 'green', INVESTIGATING: 'blue',
  SUCCEEDED: 'green', FAILED: 'red', PENDING: 'amber', LABEL_CREATED: 'gray', IN_TRANSIT: 'blue', OUT_FOR_DELIVERY: 'blue', EXCEPTION: 'red',
  COMPLETED: 'green', AWAITING_APPROVAL: 'gold', UNKNOWN: 'red', ESCALATED: 'amber', EXECUTED: 'green'
};
export const Badge = ({ children, tone = 'gray', className }: { children: ReactNode; tone?: keyof typeof TONES; className?: string }) =>
  <span className={clsx('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset', TONES[tone], className)}>{children}</span>;
export const StatusBadge = ({ status }: { status: string }) =>
  <Badge tone={(STATUS[status] ?? 'gray') as any}>{status.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}</Badge>;

export const Skeleton = ({ className }: { className?: string }) => <div className={clsx('skeleton', className)} aria-hidden />;

/** Isometric "3D" parcel illustration built with CSS transforms — no assets, honours reduced motion. */
export function EmptyState({ title, body, action, icon }: { title: string; body?: string; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center animate-fadeUp">
      <div className="relative mb-6 h-24 w-24 [perspective:600px]" aria-hidden>
        <div className="absolute inset-0 animate-float rounded-2xl bg-gradient-to-br from-emerald-700 to-emerald-950 shadow-lift [--rx:18deg] [--ry:-24deg] [transform-style:preserve-3d]">
          <div className="absolute inset-x-0 top-1/2 h-px bg-gold-500/70" /><div className="absolute inset-y-0 left-1/2 w-px bg-gold-500/70" />
          <div className="absolute inset-0 grid place-items-center text-gold-300">{icon ?? <PackageOpen className="h-9 w-9" />}</div>
        </div>
        <div className="absolute -bottom-4 left-1/2 h-3 w-20 -translate-x-1/2 rounded-[50%] bg-emerald-950/15 blur-md" />
      </div>
      <h3 className="display text-xl">{title}</h3>
      {body && <p className="mt-2 max-w-sm text-sm text-charcoal-400">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>);
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const e = error instanceof ApiError ? error : null;
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-xl2 border border-danger/20 bg-red-50/60 px-6 py-10 text-center">
      <AlertTriangle className="h-7 w-7 text-danger" aria-hidden />
      <p className="font-semibold text-charcoal-700">{e?.message ?? 'Something went wrong while loading this.'}</p>
      {e?.requestId && <p className="text-xs text-charcoal-400">Reference: {e.requestId}</p>}
      {retry && <Button variant="outline" size="sm" onClick={retry}>Try again</Button>}
    </div>);
}

export const Field = ({ label, error, hint, children, htmlFor }: { label: string; error?: string; hint?: string; children: ReactNode; htmlFor: string }) => (
  <div>
    <label htmlFor={htmlFor} className="label">{label}</label>
    {children}
    {error ? <p className="mt-1 text-xs font-medium text-danger" role="alert">{error}</p> : hint ? <p className="mt-1 text-xs text-charcoal-400">{hint}</p> : null}
  </div>);
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(({ className, invalid, ...p }, ref) =>
  <input ref={ref} aria-invalid={invalid || undefined} {...p} className={clsx('input', invalid && 'border-danger focus:border-danger focus:ring-danger/10', className)} />);
Input.displayName = 'Input';
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...p }, ref) => <select ref={ref} {...p} className={clsx('input pr-8', className)} />);
Select.displayName = 'Select';
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => <textarea ref={ref} {...p} className={clsx('input min-h-[96px]', className)} />);
Textarea.displayName = 'Textarea';

export function KpiCard({ label, value, sub, icon, accent }: { label: string; value: ReactNode; sub?: ReactNode; icon?: ReactNode; accent?: boolean }) {
  return (
    <div className={clsx('group relative overflow-hidden rounded-xl2 p-5 transition hover:-translate-y-0.5', accent ? 'emerald-surface text-white shadow-lift' : 'card hover:shadow-lift')}>
      {accent && <div className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-gold-500/20 blur-2xl" />}
      <div className="flex items-start justify-between">
        <p className={clsx('text-xs font-semibold uppercase tracking-wider', accent ? 'text-gold-300' : 'text-charcoal-400')}>{label}</p>
        {icon && <span className={clsx('grid h-9 w-9 place-items-center rounded-xl', accent ? 'bg-white/10 text-gold-300' : 'bg-emerald-50 text-emerald-800')}>{icon}</span>}
      </div>
      <p className={clsx('mt-3 font-display text-[28px] leading-none tracking-tight', accent ? 'text-white' : 'text-emerald-900')}>{value}</p>
      {sub && <p className={clsx('mt-2 text-xs', accent ? 'text-white/70' : 'text-charcoal-400')}>{sub}</p>}
    </div>);
}

export function Table({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead><tr className="border-b border-ivory-200 text-[11px] uppercase tracking-wider text-charcoal-400">{head.map((h, i) => <th key={i} scope="col" className="whitespace-nowrap px-4 py-3 font-semibold">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-ivory-200">{children}</tbody>
      </table>
      {empty && <p className="px-4 py-10 text-center text-sm text-charcoal-400">Nothing here yet.</p>}
    </div>);
}

export function Pagination({ page, totalPages, onPage }: { page: number; totalPages: number; onPage: (p: number) => void }) {
  if (totalPages <= 1) return null;
  return (
    <nav aria-label="Pagination" className="mt-6 flex items-center justify-center gap-2">
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <span className="px-3 text-sm text-charcoal-400">Page {page} of {totalPages}</span>
      <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>Next</Button>
    </nav>);
}

export const SectionTitle = ({ eyebrow, title, action }: { eyebrow?: string; title: string; action?: ReactNode }) => (
  <div className="mb-5 flex items-end justify-between gap-4">
    <div>{eyebrow && <p className="eyebrow mb-1">{eyebrow}</p>}<h2 className="display text-2xl md:text-[28px]">{title}</h2></div>{action}
  </div>);
