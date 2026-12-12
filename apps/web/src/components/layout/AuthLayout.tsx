import type { ReactNode } from 'react';
import { Logo } from './Logo';
export function AuthLayout({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <div className="emerald-surface relative hidden flex-col justify-between overflow-hidden p-12 text-white lg:flex">
        <Logo light />
        <div className="relative z-10 max-w-md">
          <p className="eyebrow text-gold-300">Trusted commerce</p>
          <h2 className="mt-3 font-display text-5xl leading-[1.05]">Curated makers. <span className="text-gold-500">Honest</span> inventory.</h2>
          <p className="mt-5 text-white/70">Every item you see is reserved the moment you check out — nobody else can buy the last one out from under you.</p>
        </div>
        <div className="pointer-events-none absolute -bottom-32 -right-24 h-[520px] w-[520px] rounded-full border border-gold-500/30" /><div className="pointer-events-none absolute -bottom-20 -right-10 h-[380px] w-[380px] rounded-full border border-white/10" />
        <p className="relative z-10 text-xs text-white/40">Demo accounts use password Marketsphere#2026 — see README.</p>
      </div>
      <div className="flex items-center justify-center p-6 md:p-12">
        <div className="w-full max-w-sm animate-fadeUp">
          <div className="mb-8 lg:hidden"><Logo /></div>
          <h1 className="display text-3xl">{title}</h1><p className="mt-2 text-sm text-charcoal-400">{subtitle}</p>
          <div className="mt-8">{children}</div>
        </div>
      </div>
    </div>);
}
