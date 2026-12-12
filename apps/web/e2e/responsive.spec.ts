import { test, expect } from '@playwright/test';
test('storefront is usable on mobile', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('link', { name: 'Shop' }).last().click();
  await expect(page.getByRole('heading', { name: 'All products' })).toBeVisible();
});
