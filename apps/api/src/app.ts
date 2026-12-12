import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import YAML from 'yaml';
import { config, isProd } from './config.js';
import { logger } from './lib/logger.js';
import { observe, inc } from './lib/metrics.js';
import { notFound } from './lib/errors.js';
import { requestId } from './middleware/requestId.js';
import { rateLimit } from './middleware/rateLimit.js';
import { errorHandler } from './middleware/errorHandler.js';
import { healthRouter } from './modules/health.js';
import { authRouter } from './modules/auth.js';
import { catalogRouter } from './modules/catalog.js';
import { sellersRouter } from './modules/sellers.js';
import { cartRouter } from './modules/cart.js';
import { ordersRouter } from './modules/orders.js';
import { webhooksRouter } from './modules/webhooks.js';
import { inventoryRouter } from './modules/inventory.js';
import { returnsRouter } from './modules/returns.js';
import { reviewsRouter } from './modules/reviews.js';
import { couponsRouter } from './modules/coupons.js';
import { settlementsRouter } from './modules/settlements.js';
import { supportRouter } from './modules/support.js';
import { adminRouter } from './modules/admin.js';
import { analyticsRouter } from './modules/analytics.js';
import { aiRouter } from './modules/ai.js';
import { feedsRouter } from './modules/feeds.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const specPath = [path.resolve(here, '../openapi/openapi.yaml'), path.resolve(here, '../../openapi/openapi.yaml')].find((p) => { try { readFileSync(p); return true; } catch { return false; } });
export const openapi = specPath ? YAML.parse(readFileSync(specPath, 'utf8')) : { openapi: '3.1.0', info: { title: 'MarketSphere', version: '1' }, paths: {} };

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', isProd ? 1 : false); // behind exactly one reverse proxy in production
  app.use(requestId);
  app.use(pinoHttp({ logger, genReqId: (req) => (req as any).id, customProps: (req) => ({ requestId: (req as any).id }), autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false } }));
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'https:'] } },
    crossOriginResourcePolicy: { policy: 'same-site' } }));
  const origins = config.CORS_ORIGINS.split(',').map((s) => s.trim());
  app.use(cors({ origin: (o, cb) => cb(null, !o || origins.includes(o)), credentials: true, allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'], exposedHeaders: ['X-Request-Id', 'RateLimit-Remaining', 'Retry-After'] }));
  app.use((req, res, next) => {
    const t = process.hrtime.bigint();
    res.on('finish', () => {
      const route = (req.route?.path as string) ?? (res.statusCode === 404 ? 'unmatched' : req.path.split('/').slice(0, 4).join('/'));
      observe('ms_http_request_duration_seconds', { method: req.method, route }, Number(process.hrtime.bigint() - t) / 1e9);
      inc('ms_http_requests_total', { method: req.method, status: res.statusCode });
    });
    next();
  });

  app.use(healthRouter);
  app.use('/api/v1', webhooksRouter); // raw body parser: must be mounted before express.json
  app.use(express.json({ limit: '100kb' }));
  app.use('/api/v1', rateLimit({ name: 'global', windowSec: 60, max: 600, key: (req) => req.ip ?? 'anon' }));
  app.get('/api/v1/openapi.json', (_req, res) => res.json(openapi));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'MarketSphere API' }));
  const v1 = express.Router();
  v1.use('/auth', authRouter);
  for (const r of [catalogRouter, sellersRouter, cartRouter, ordersRouter, inventoryRouter, returnsRouter, reviewsRouter, couponsRouter,
    settlementsRouter, supportRouter, adminRouter, analyticsRouter, aiRouter, feedsRouter]) v1.use(r);
  app.use('/api/v1', v1);
  app.use((_req, _res, next) => next(notFound('Route')));
  app.use(errorHandler);
  return app;
}
