import { fileURLToPath } from 'node:url';

/** @type {import('next').NextConfig} */
// NEXT_PUBLIC_API_URL is inlined into the browser bundle at build time and also feeds the CSP connect-src below.
// On Vercel the build fails fast on a misconfigured value instead of shipping a bundle that calls the wrong host.
const api = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1').replace(/\/+$/, '');
const originOf = (name, value) => { try { return new URL(value).origin; } catch { throw new Error(`[MarketSphere] ${name} is not a valid absolute URL`); } };
const apiOrigin = originOf('NEXT_PUBLIC_API_URL', api);
if (process.env.VERCEL) {
  const problems = [];
  if (!process.env.NEXT_PUBLIC_API_URL) problems.push('NEXT_PUBLIC_API_URL is not set for this environment');
  if (!api.startsWith('https://')) problems.push(`NEXT_PUBLIC_API_URL must use https (got origin ${apiOrigin})`);
  if (!/\/api\/v1$/.test(new URL(api).pathname)) problems.push('NEXT_PUBLIC_API_URL must end with /api/v1');
  if (process.env.API_INTERNAL_URL) {
    const internalOrigin = originOf('API_INTERNAL_URL', process.env.API_INTERNAL_URL);
    if (internalOrigin !== apiOrigin) problems.push(`browser API origin ${apiOrigin} differs from server API origin ${internalOrigin} (API_INTERNAL_URL); both must point to the main backend API`);
  }
  if (problems.length) throw new Error(`[MarketSphere] Invalid API configuration for this Vercel build:\n - ${problems.join('\n - ')}`);
}
console.log(`[MarketSphere] browser API base (inlined at build): ${apiOrigin}${new URL(api).pathname}`);
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Content-Security-Policy', value: `default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}; connect-src 'self' ${apiOrigin}; font-src 'self' data:; frame-ancestors 'none'` }
];
export default {
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@marketsphere/shared'],
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  eslint: { dirs: ['src'] },
  async headers() { return [{ source: '/:path*', headers: securityHeaders }]; }
};
