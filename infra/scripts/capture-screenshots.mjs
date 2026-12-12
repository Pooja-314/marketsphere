import { chromium } from '/home/claude/MarketSphere/node_modules/playwright/index.mjs';
const B = 'http://localhost:3000';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
async function shot(ctx, path, name, wait = 1800) { const p = await ctx.newPage(); await p.goto(B + path, { waitUntil: 'networkidle' }); await p.waitForTimeout(wait); await p.screenshot({ path: `/tmp/shots/${name}.png`, fullPage: false }); const errs = []; await p.close(); return errs; }
async function login(email) { const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage(); await p.goto(B + '/login'); await p.fill('#email', email); await p.fill('#password', 'Marketsphere#2026'); await p.click('button[type=submit]'); await p.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }); await p.close(); return ctx; }
const anon = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const errors = [];
anon.on('page', (pg) => { pg.on('console', (m) => m.type() === 'error' && errors.push(m.text())); pg.on('response', (r) => r.status() >= 400 && errors.push(r.status() + ' ' + r.url())); });
await shot(anon, '/', 'landing', 2500);
await shot(anon, '/products', 'products');
const mob = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
await shot(mob, '/', 'landing-mobile', 2000);
for (const [email, path, name] of [['admin@marketsphere.test', '/admin', 'admin'], ['seller@marketsphere.test', '/seller', 'seller'], ['warehouse@marketsphere.test', '/warehouse', 'warehouse'], ['support@marketsphere.test', '/support', 'support']]) {
  const ctx = await login(email); ctx.on('page', (pg) => pg.on('response', (r) => r.status() >= 400 && errors.push(name + ' ' + r.status() + ' ' + r.url())));
  await shot(ctx, path, name, 2500); await ctx.close();
}
const c = await login('customer@marketsphere.test');
const pid = await (await fetch('http://localhost:4000/api/v1/products?pageSize=1&q=chronograph')).json();
await shot(c, `/products/${pid.data[0].id}`, 'product-detail');
await shot(c, '/orders', 'orders');
console.log('console errors:', errors.slice(0, 10));
await browser.close();
