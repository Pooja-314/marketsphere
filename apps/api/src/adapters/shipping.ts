import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { sign } from './signature.js';

export interface Label { trackingNumber: string; carrier: string; labelUrl: string }
export interface ShippingProvider {
  readonly name: string; readonly isSandbox: boolean;
  createLabel(i: { shipmentKey: string; fromWarehouse: string; toCountry: string; parcels: number }): Promise<Label>;
}

/** SANDBOX ONLY: deterministic labels; no carrier is contacted. */
export class SandboxShippingProvider implements ShippingProvider {
  readonly name = 'sandbox'; readonly isSandbox = true;
  async createLabel(i: { shipmentKey: string; fromWarehouse: string; toCountry: string; parcels: number }): Promise<Label> {
    const tn = 'SBX' + createHash('sha256').update(i.shipmentKey).digest('hex').slice(0, 12).toUpperCase();
    return { trackingNumber: tn, carrier: 'SandboxExpress', labelUrl: `https://sandbox.invalid/labels/${tn}.pdf` };
  }
  buildEvent(trackingNumber: string, status: string, eventId?: string) {
    const event = { id: eventId ?? `shpevt_${trackingNumber}_${status}_${Date.now()}`, trackingNumber, status, occurredAt: new Date().toISOString() };
    const raw = JSON.stringify(event);
    return { raw, signature: sign(config.SHIPPING_WEBHOOK_SECRET, raw), event };
  }
}
export const shippingProvider = new SandboxShippingProvider();
