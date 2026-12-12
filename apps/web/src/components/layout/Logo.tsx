import Link from 'next/link';
export function Logo({ light = false, href = '/' }: { light?: boolean; href?: string }) {
  return (
    <Link href={href} className="group inline-flex items-center gap-2.5" aria-label="MarketSphere home">
      <span className="relative grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-emerald-700 to-emerald-950 shadow-lift ring-1 ring-gold-500/40">
        <svg viewBox="0 0 32 32" className="h-5 w-5" aria-hidden><circle cx="16" cy="16" r="10" fill="none" stroke="#D6B56D" strokeWidth="2" /><ellipse cx="16" cy="16" rx="4.5" ry="10" fill="none" stroke="#E8D3A2" strokeWidth="1.4" /><path d="M6.5 13h19M6.5 19h19" stroke="#E8D3A2" strokeWidth="1.2" /></svg>
      </span>
      <span className={`font-display text-[21px] font-semibold tracking-tight ${light ? 'text-white' : 'text-emerald-900'}`}>Market<span className="text-gold-500">Sphere</span></span>
    </Link>);
}
