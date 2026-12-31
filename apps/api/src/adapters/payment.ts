import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { sign } from './signature.js';

export interface PaymentIntent { providerPaymentId: string; clientSecret: string; status: 'REQUIRES_PAYMENT' }
export interface ProviderRefund { providerRefundId: string; status: 'SUCCEEDED' | 'FAILED' | 'PENDING'; failureReason?: string }
export interface PaymentEvent { id: string; type: 'payment.succeeded' | 'payment.failed' | 'refund.succeeded'; data: { paymentId: string; amountMinor: number; currency: string; refundId?: string; failureReason?: string }; created: number }

export interface PaymentProvider {
  readonly name: string;
  readonly isSandbox: boolean;
  createIntent(input: { amountMinor: number; currency: string; orderId: string; idempotencyKey: string }): Promise<PaymentIntent>;
  refund(input: { providerPaymentId: string; amountMinor: number; idempotencyKey: string }): Promise<ProviderRefund>;
  /** Current state of a refund the provider already accepted. */
  getRefund(providerRefundId: string): Promise<ProviderRefund>;
  /** How long the provider remembers an idempotency key. Repeating a refund after that could pay twice. */
  readonly idempotencyWindowMs: number;
}

const det = (prefix: string, key: string) => `${prefix}_${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;

/**
 * SANDBOX ONLY. Deterministic provider: ids are derived from idempotency keys so retries return the same object,
 * exactly like a real provider honouring Idempotency-Key. No money moves. Not a production integration.
 */
export class SandboxPaymentProvider implements PaymentProvider {
  readonly name = 'sandbox';
  readonly isSandbox = true;
  readonly idempotencyWindowMs = 24 * 3600_000;
  public failNextRefund = false;
  /** Next refund answers late: TIMEOUT throws after the refund was made, PENDING settles on lookup or webhook. */
  public nextRefund: 'TIMEOUT' | 'PENDING' | null = null;
  private declined = new Set<string>(); // a real provider repeats its first answer for the same key
  async createIntent(i: { amountMinor: number; currency: string; orderId: string; idempotencyKey: string }): Promise<PaymentIntent> {
    if (i.amountMinor <= 0) throw new Error('amount must be positive');
    const id = det('pi', i.idempotencyKey);
    return { providerPaymentId: id, clientSecret: `${id}_secret_${det('cs', id).slice(3, 15)}`, status: 'REQUIRES_PAYMENT' };
  }
  async refund(i: { providerPaymentId: string; amountMinor: number; idempotencyKey: string }): Promise<ProviderRefund> {
    if (this.failNextRefund) { this.failNextRefund = false; this.declined.add(det('re', i.idempotencyKey)); }
    const late = this.nextRefund; this.nextRefund = null;
    if (late === 'TIMEOUT') throw new Error('sandbox_forced_timeout');
    if (late === 'PENDING') return { providerRefundId: det('re', i.idempotencyKey), status: 'PENDING' };
    return this.getRefund(det('re', i.idempotencyKey));
  }
  async getRefund(id: string): Promise<ProviderRefund> {
    return this.declined.has(id) ? { providerRefundId: id, status: 'FAILED', failureReason: 'sandbox_forced_failure' } : { providerRefundId: id, status: 'SUCCEEDED' };
  }
  /** Simulates the provider calling our webhook after the customer confirms the card. */
  buildEvent(type: PaymentEvent['type'], data: PaymentEvent['data'], eventId?: string) {
    const event: PaymentEvent = { id: eventId ?? det('evt', `${type}:${data.paymentId}:${Date.now()}:${Math.random()}`), type, data, created: Math.floor(Date.now() / 1000) };
    const raw = JSON.stringify(event);
    return { raw, signature: sign(config.PAYMENT_WEBHOOK_SECRET, raw), event };
  }
}

export const paymentProvider = new SandboxPaymentProvider();
