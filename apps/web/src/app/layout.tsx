import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Providers } from '@/components/layout/providers';

export const metadata: Metadata = { title: { default: 'MarketSphere — Curated multi-vendor marketplace', template: '%s · MarketSphere' }, description: 'Premium independent sellers, verified inventory and fast fulfilment.' };
export const viewport: Viewport = { themeColor: '#064E3B' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body><Providers>{children}</Providers></body></html>;
}
