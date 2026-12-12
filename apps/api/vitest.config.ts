import { defineConfig } from 'vitest/config';
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/marketsphere_test';
export default defineConfig({
  test: {
    globalSetup: ['./test/globalSetup.ts'],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
    env: {
      NODE_ENV: 'test', DATABASE_URL: DB, TEST_DATABASE_URL: DB, REDIS_URL: 'redis://localhost:6399',
      JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef0123456789', JWT_REFRESH_SECRET: 'test-refresh-secret-0123456789abcdef012345678',
      PAYMENT_WEBHOOK_SECRET: 'whsec_test_0123456789abcdef', SHIPPING_WEBHOOK_SECRET: 'shpsec_test_0123456789abcdef',
      AI_SERVICE_TOKEN: 'internal-test-token-0123456789', AI_SERVICE_URL: 'http://127.0.0.1:59999', RATE_LIMIT_DISABLED: 'true',
      STORAGE_LOCAL_DIR: '/tmp/ms-test-uploads', RESERVATION_TTL_SECONDS: '900'
    },
    coverage: { provider: 'v8', reporter: ['text-summary', 'json-summary'], include: ['src/**'], exclude: ['src/server.ts'] }
  }
});
