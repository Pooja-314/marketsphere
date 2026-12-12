// HTTP load test for read-heavy storefront paths. Usage: BASE=http://localhost:4000 node tests/performance/load-test.mjs
// Run against an API instance started with RATE_LIMIT_DISABLED=true (otherwise the limiter correctly returns 429s).
import autocannon from 'autocannon';
const BASE = process.env.BASE ?? 'http://localhost:4000';
const products = await (await fetch(`${BASE}/api/v1/products?pageSize=20`)).json();
const ids = products.data.map((p) => p.id);
const scenarios = [
  { name: 'search: full-text + filters', path: '/api/v1/products?q=watch&sort=rating&pageSize=12' },
  { name: 'catalog: category page', path: '/api/v1/products?category=electronics&inStock=true' },
  { name: 'product detail', requests: ids.map((id) => ({ method: 'GET', path: `/api/v1/products/${id}` })) },
  { name: 'categories', path: '/api/v1/categories' }
];
const out = [];
for (const s of scenarios) {
  const r = await autocannon({ url: BASE + (s.path ?? ''), requests: s.requests, connections: 50, duration: 10 });
  out.push({ scenario: s.name, reqPerSec: Math.round(r.requests.average), p50ms: r.latency.p50, p90ms: r.latency.p90, p97_5ms: r.latency.p97_5, p99ms: r.latency.p99, non2xx: r.non2xx, errors: r.errors });
}
console.table(out);
console.log(JSON.stringify(out));
