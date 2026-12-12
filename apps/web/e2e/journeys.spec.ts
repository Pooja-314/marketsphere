import { test, expect, type Page, type Browser } from '@playwright/test';

const PW = 'Marketsphere#2026';
async function signIn(browser: Browser, email: string, password = PW): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  return page;
}

test.describe.serial('customer journey: register → browse → cart → checkout → pay → track → return', () => {
  const email = `e2e-${Date.now()}@example.com`;
  let orderUrl = '';

  test('register, browse, add to bag and check out', async ({ page }) => {
    await page.goto('/register');
    await page.getByLabel('Full name').fill('E2E Shopper');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('Emerald2026pass');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL('/');

    await page.getByLabel('Search products').first().fill('keyboard');
    await page.getByLabel('Search products').first().press('Enter');
    await expect(page.getByRole('heading', { name: /Results for/ })).toBeVisible();
    await page.getByRole('link', { name: /Mechanical Keyboard Pro/ }).first().click();
    await expect(page.getByRole('heading', { name: 'Mechanical Keyboard Pro' })).toBeVisible();
    await page.getByRole('button', { name: 'Add to bag' }).click();
    await expect(page.getByText(/Added 1 × Mechanical Keyboard Pro/)).toBeVisible();

    await page.getByRole('link', { name: /Cart, 1 items/ }).click();
    await page.getByRole('link', { name: 'Checkout' }).click();
    // Client-side validation first
    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(page.getByText('String must contain at least 2 character(s)').first()).toBeVisible();
    await page.getByLabel('Full name').fill('E2E Shopper');
    await page.getByLabel('Address line 1').fill('1 Emerald Way');
    await page.getByLabel('City').fill('Springfield');
    await page.getByLabel('State / region').fill('IL');
    await page.getByLabel('Postal code').fill('62701');
    await page.getByLabel('Coupon code').fill('WELCOME10');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByText('WELCOME10 applied')).toBeVisible();
    await page.getByRole('button', { name: 'Place order' }).click();
    await page.waitForURL(/\/orders\/[0-9a-f-]+\?placed=1/);
    orderUrl = page.url().split('?')[0];
    await expect(page.getByText('Order placed. Your items are reserved')).toBeVisible();
    await expect(page.getByText(/Reservation expires in/)).toBeVisible();
  });

  test('pays with the sandbox card and sees confirmation', async ({ browser }) => {
    const page = await signIn(browser, email, 'Emerald2026pass');
    await page.goto(orderUrl);
    await page.getByRole('button', { name: 'Pay with test card' }).click();
    await expect(page.getByText('Payment confirmed — thank you!')).toBeVisible();
    await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();
  });

  test('warehouse packs, labels and the carrier delivers (sandbox)', async ({ browser }) => {
    const wh = await signIn(browser, 'warehouse@marketsphere.test');
    await wh.goto('/warehouse/fulfilment');
    const card = wh.locator('div.card', { hasText: 'Mechanical Keyboard Pro' }).filter({ hasText: 'Pick list' }).first();
    await card.getByRole('button', { name: 'Pack & create label' }).click();
    await expect(wh.getByText('Shipment created & label generated')).toBeVisible();
    const shippedCard = wh.locator('div.card', { hasText: 'Mechanical Keyboard Pro' }).filter({ hasText: 'Mark delivered' }).first();
    await shippedCard.getByRole('button', { name: 'Mark delivered' }).click();
    await expect(wh.getByText('Carrier event sent (sandbox)')).toBeVisible();
  });

  test('customer tracks delivery and requests a return', async ({ browser }) => {
    const page = await signIn(browser, email, 'Emerald2026pass');
    await page.goto(orderUrl);
    await expect(page.getByRole('list', { name: 'Order progress' }).locator('[aria-current="step"]')).toContainText('Delivered');
    await page.getByLabel(/Quantity of Mechanical Keyboard Pro to return/).fill('1');
    await page.getByLabel('Return reason').fill('Switches feel inconsistent');
    await page.getByRole('button', { name: 'Submit return' }).click();
    await expect(page.getByText(/we usually review within one business day/)).toBeVisible();
  });
});

test('seller creates a product with variants and sees validation', async ({ browser }) => {
  const page = await signIn(browser, 'seller@marketsphere.test');
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  await page.getByRole('link', { name: 'Products' }).click();
  await page.getByRole('button', { name: 'New product' }).click();
  await page.getByRole('button', { name: 'Publish product' }).click();
  await expect(page.getByText(/at least 3 character/).first()).toBeVisible();
  const sku = `E2E-${Date.now().toString().slice(-6)}`;
  await page.getByLabel('Title').fill(`E2E Silk Pocket Square ${sku}`);
  await page.getByLabel('Category').selectOption('fashion');
  await page.getByLabel('SKU').fill(sku);
  await page.getByLabel('Variant name').fill('Emerald');
  await page.getByLabel('Price in cents').fill('4500');
  await page.getByRole('button', { name: 'Publish product' }).click();
  await expect(page.getByText('Product published')).toBeVisible();
  await expect(page.getByText(sku).first()).toBeVisible();
});

test('admin reviews the marketplace and approves a seller application', async ({ browser }) => {
  const page = await signIn(browser, 'admin@marketsphere.test');
  await expect(page.getByText('Gross merchandise value')).toBeVisible();
  await expect(page.getByText('Inventory & payments reconcile')).toBeVisible();
  await page.getByRole('link', { name: 'Sellers' }).click();
  const app = page.locator('div.card', { hasText: 'Kintsugi Ceramics' }).filter({ has: page.getByRole('button', { name: 'Approve' }) });
  if (await app.count()) { await app.getByRole('button', { name: 'Approve' }).click(); await expect(page.getByText('Decision recorded')).toBeVisible(); }
  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();
});

test('authorization: a customer cannot open the admin console', async ({ browser }) => {
  const page = await signIn(browser, 'customer@marketsphere.test');
  await page.goto('/admin');
  await expect(page.getByText("This area isn't available for your account")).toBeVisible();
});

test('AI assistant answers with citations from store policy', async ({ browser }) => {
  const page = await signIn(browser, 'customer@marketsphere.test');
  await page.getByRole('button', { name: 'Open assistant' }).click();
  await page.getByRole('button', { name: 'How long do I have to return an item?' }).click();
  await expect(page.getByText(/30 days/).first()).toBeVisible();
  await expect(page.getByText(/source(s)? used/)).toBeVisible();
});
