'use client';
import { useEffect, useRef } from 'react';

/** Lightweight 3D product stage built with CSS perspective (no WebGL bundle): floating product "plinths" orbiting a
 *  gold ring, with pointer parallax. Pointer effect is disabled for reduced-motion users (static composition remains). */
const ITEMS = [
  { src: '/products/watch.svg', x: 0, y: -10, z: 120, r: -8, s: 1.08 },
  { src: '/products/headphones.svg', x: -150, y: 40, z: 20, r: 10, s: 0.86 },
  { src: '/products/bag.svg', x: 150, y: 60, z: 0, r: -12, s: 0.88 },
  { src: '/products/perfume.svg', x: -90, y: -120, z: -60, r: 6, s: 0.62 },
  { src: '/products/ceramics.svg', x: 110, y: -120, z: -90, r: -4, s: 0.6 }
];

export function Hero3D() {
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const x = e.clientX / window.innerWidth - 0.5, y = e.clientY / window.innerHeight - 0.5;
        if (stage.current) stage.current.style.transform = `rotateX(${10 - y * 10}deg) rotateY(${-14 + x * 16}deg)`;
      });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => { window.removeEventListener('pointermove', onMove); cancelAnimationFrame(raf); };
  }, []);
  return (
    <div className="relative h-[420px] w-full [perspective:1100px] md:h-[520px]" aria-hidden>
      <div className="absolute left-1/2 top-1/2 h-[380px] w-[380px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-gold-500/20 blur-3xl" />
      <div ref={stage} className="absolute inset-0 transition-transform duration-300 ease-out [transform-style:preserve-3d] [transform:rotateX(10deg)_rotateY(-14deg)]">
        <div className="absolute left-1/2 top-1/2 h-[360px] w-[360px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-gold-500/50 [transform:rotateX(74deg)_translateZ(-120px)]" />
        <div className="absolute left-1/2 top-1/2 h-[460px] w-[460px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/10 [transform:rotateX(74deg)_translateZ(-140px)]" />
        {ITEMS.map((it, i) => (
          <div key={it.src} className="absolute left-1/2 top-1/2 [transform-style:preserve-3d]" style={{ transform: `translate(-50%,-50%) translate3d(${it.x}px, ${it.y}px, ${it.z}px) scale(${it.s})` }}>
            <div className="animate-float [transform-style:preserve-3d]" style={{ animationDelay: `${i * -1.3}s`, ['--rx' as any]: '0deg', ['--ry' as any]: `${it.r}deg` }}>
              <div className="h-[210px] w-[170px] overflow-hidden rounded-[22px] bg-white/95 p-2 shadow-[0_40px_80px_-30px_rgba(0,0,0,.6)] ring-1 ring-gold-500/40">
                <img src={it.src} alt="" className="h-full w-full rounded-[16px] object-cover" />
              </div>
              <div className="mx-auto mt-6 h-4 w-28 rounded-[50%] bg-black/30 blur-md [transform:rotateX(80deg)]" />
            </div>
          </div>))}
      </div>
    </div>);
}
