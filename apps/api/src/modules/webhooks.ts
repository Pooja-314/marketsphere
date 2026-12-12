import { Router, raw } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { ah, ok } from '../lib/http.js';
import { AppError, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { inc } from '../lib/metrics.js';
import { verify } from '../adapters/signature.js';
import { processPaymentEvent } from '../services/payments.js';
import { processShippingEvent } from '../services/shipping.js';

export const webhooksRouter = Router();

const paymentEventSchema = z.object({
  id: z.string().min(3).max(100), type: z.enum(['payment.succeeded', 'payment.failed', 'refund.succeeded']), created: z.number().int(),
  data: z.object({ paymentId: z.string().min(3).max(100), amountMinor: z.number().int().positive(), currency: z.string().length(3), refundId: z.string().optional(), failureReason: z.string().max(200).optional() })
});
const shippingEventSchema = z.object({ id: z.string().min(3).max(150), trackingNumber: z.string().min(3).max(60), status: z.string().max(40), occurredAt: z.string().optional() });

export async function handlePaymentWebhook(provider: string, body: Buffer, signature: string | undefined) {
  if (provider !== config.PAYMENT_PROVIDER) throw notFound('Webhook');
  const v = verify(config.PAYMENT_WEBHOOK_SECRET, body, signature);
  if (!v.ok) { inc('ms_webhook_rejected_total', { kind: 'payment' }); logger.warn({ reason: v.reason }, 'payment webhook rejected'); throw new AppError(400, 'INVALID_SIGNATURE', 'Webhook signature verification failed'); }
  const parsed = paymentEventSchema.safeParse(JSON.parse(body.toString('utf8')));
  if (!parsed.success) throw new AppError(400, 'INVALID_EVENT', 'Unrecognised event payload');
  return processPaymentEvent(provider, parsed.data);
}
export async function handleShippingWebhook(provider: string, body: Buffer, signature: string | undefined) {
  if (provider !== config.SHIPPING_PROVIDER) throw notFound('Webhook');
  const v = verify(config.SHIPPING_WEBHOOK_SECRET, body, signature);
  if (!v.ok) { inc('ms_webhook_rejected_total', { kind: 'shipping' }); throw new AppError(400, 'INVALID_SIGNATURE', 'Webhook signature verification failed'); }
  const parsed = shippingEventSchema.safeParse(JSON.parse(body.toString('utf8')));
  if (!parsed.success) throw new AppError(400, 'INVALID_EVENT', 'Unrecognised event payload');
  return processShippingEvent(provider, parsed.data);
}

// Raw body is required: the signature is computed over the exact bytes received.
webhooksRouter.post('/webhooks/payments/:provider', raw({ type: 'application/json', limit: '256kb' }), ah(async (req, res) => {
  ok(res, await handlePaymentWebhook(req.params.provider, req.body as Buffer, req.header('ms-signature')));
}));
webhooksRouter.post('/webhooks/shipping/:provider', raw({ type: 'application/json', limit: '256kb' }), ah(async (req, res) => {
  ok(res, await handleShippingWebhook(req.params.provider, req.body as Buffer, req.header('ms-signature')));
}));
