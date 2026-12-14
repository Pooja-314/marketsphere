import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.string().default('info'),
  API_PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be >= 32 chars'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be >= 32 chars'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(14),
  RESERVATION_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  PLATFORM_COMMISSION_BPS: z.coerce.number().int().min(0).max(5000).default(1000),
  PAYMENT_PROVIDER: z.enum(['sandbox']).default('sandbox'),
  PAYMENT_WEBHOOK_SECRET: z.string().min(16),
  SHIPPING_PROVIDER: z.enum(['sandbox']).default('sandbox'),
  SHIPPING_WEBHOOK_SECRET: z.string().min(16),
  EMAIL_PROVIDER: z.enum(['console', 'smtp']).default('console'),
  STORAGE_PROVIDER: z.enum(['local']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('./uploads-data'),
  AI_SERVICE_URL: z.string().url().default('http://localhost:8000'),
  AI_SERVICE_TOKEN: z.string().min(16),
  // 'embedded' runs BullMQ processors, schedules and the outbox relay inside the API process (single free instance);
  // 'off' leaves background jobs to the dedicated worker (apps/worker).
  JOBS_MODE: z.enum(['embedded', 'off']).default('off'),
  AI_FEATURES_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  APP_BASE_URL: z.string().default('http://localhost:3000')
});

export type Config = z.infer<typeof schema>;

function load(): Config {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    // Fail fast at boot; print which keys are wrong but never their values.
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}

export const config = load();
export const isProd = config.NODE_ENV === 'production';
