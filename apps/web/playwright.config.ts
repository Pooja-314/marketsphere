import { defineConfig, devices } from '@playwright/test';
/** E2E runs against a running stack (docker compose up, or the four dev servers). */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'off',
    ...(process.env.CHROME_PATH ? { launchOptions: { executablePath: process.env.CHROME_PATH } } : {})
  },
  projects: [{ name: 'desktop-chrome', use: { ...devices['Desktop Chrome'] }, testIgnore: /responsive/ }, { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /responsive/ }]
});
