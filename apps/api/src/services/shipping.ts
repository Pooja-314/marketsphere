import { query, tx } from '../lib/db.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { notify } from '../lib/outbox.js';
import { inc } from '../lib/metrics.js';
import { shippingProvider } from '../adapters/shipping.js';
import { transition } from './orders.js';

const RANK: Record<string, number> = { LABEL_CREATED: 0, IN_TRANSIT: 1, OUT_FOR_DELIVERY: 2, EXCEPTION: 2, DELIVERED: 3, RETURNED: 4 };

/** Create a (partial) shipment. Idempotent per Idempotency-Key; fulfilled_qty can never exceed ordered qty (CHECK). */
export async function createShipment(orderId: string, items: { orderItemId: string; quantity: number }[], actorId: string, idemKey: string) {
  const prior = await query(`SELECT * FROM shipments WHERE idempotency_key = $1`, [idemKey]);
  if (prior.rows[0]) return { shipment: prior.rows[0], replayed: true };
  const o = await query(`SELECT o.status, o.shipping_address FROM orders o WHERE o.id = $1`, [orderId]);
  if (!o.rows[0]) throw notFound('Order');
  if (!['PAID', 'PROCESSING', 'PARTIALLY_SHIPPED'].includes(o.rows[0].status)) throw conflict('ORDER_NOT_FULFILLABLE', `Order in ${o.rows[0].status} cannot be shipped`);
  const wh = await query(`SELECT DISTINCT oi.warehouse_id, w.code FROM order_items oi JOIN warehouses w ON w.id = oi.warehouse_id WHERE oi.id = ANY($1::uuid[]) AND oi.order_id = $2`,
    [items.map((i) => i.orderItemId), orderId]);
  if (wh.rowCount !== 1) throw unprocessable('MIXED_WAREHOUSES', 'A shipment must contain items from exactly one warehouse of this order');
  const label = await shippingProvider.createLabel({ shipmentKey: idemKey, fromWarehouse: wh.rows[0].code, toCountry: o.rows[0].shipping_address.country, parcels: 1 });
  const shipment = await tx(async (c) => {
    const st = (await query(`SELECT status FROM orders WHERE id = $1 FOR UPDATE`, [orderId], c)).rows[0].status;
    const s = await query(`INSERT INTO shipments(order_id, warehouse_id, provider, carrier, tracking_number, label_url, idempotency_key, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [orderId, wh.rows[0].warehouse_id, shippingProvider.name, label.carrier, label.trackingNumber, label.labelUrl, idemKey, actorId], c);
    for (const it of items) {
      const u = await query(`UPDATE order_items SET fulfilled_qty = fulfilled_qty + $2 WHERE id = $1 AND order_id = $3 AND fulfilled_qty + $2 <= quantity RETURNING id`, [it.orderItemId, it.quantity, orderId], c);
      if (!u.rowCount) throw unprocessable('OVER_FULFILMENT', 'Shipment quantity exceeds what remains to be shipped');
      await query(`INSERT INTO shipment_items(shipment_id, order_item_id, quantity) VALUES ($1,$2,$3)`, [s.rows[0].id, it.orderItemId, it.quantity], c);
    }
    const rem = await query<{ left: number }>(`SELECT COALESCE(sum(quantity - fulfilled_qty),0)::int AS left FROM order_items WHERE order_id = $1`, [orderId], c);
    if (st === 'PAID') await transition(c, orderId, 'PROCESSING', actorId);
    await transition(c, orderId, rem.rows[0].left === 0 ? 'SHIPPED' : 'PARTIALLY_SHIPPED', actorId, `shipment ${label.trackingNumber}`);
    return s.rows[0];
  });
  inc('ms_shipments_created_total');
  return { shipment, replayed: false };
}

/** Carrier callback: deduplicated by event id; out-of-order (regressing) statuses are recorded but not applied. */
export async function processShippingEvent(provider: string, ev: { id: string; trackingNumber: string; status: string }) {
  return tx(async (c) => {
    const s = await query(`SELECT * FROM shipments WHERE provider = $1 AND tracking_number = $2 FOR UPDATE`, [provider, ev.trackingNumber], c);
    const ins = await query(`INSERT INTO shipping_events(provider, event_id, shipment_id, status, payload) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`,
      [provider, ev.id, s.rows[0]?.id ?? null, ev.status, ev], c);
    if (!ins.rowCount) return { duplicate: true, applied: false };
    const sh = s.rows[0];
    if (!sh) return { duplicate: false, applied: false, reason: 'unknown tracking number' };
    if (!(ev.status in RANK)) return { duplicate: false, applied: false, reason: 'unknown status' };
    if (RANK[ev.status] < RANK[sh.status]) return { duplicate: false, applied: false, reason: 'stale (out-of-order) event' };
    await query(`UPDATE shipments SET status = $2 WHERE id = $1`, [sh.id, ev.status], c);
    if (ev.status === 'DELIVERED') {
      const o = await query(`SELECT o.status, o.customer_id, o.order_number,
          (SELECT count(*) FROM shipments x WHERE x.order_id = o.id AND x.status <> 'DELIVERED')::int AS open
        FROM orders o WHERE o.id = $1 FOR UPDATE`, [sh.order_id], c);
      if (o.rows[0].status === 'SHIPPED' && o.rows[0].open === 0) {
        await transition(c, sh.order_id, 'DELIVERED', null, `carrier ${ev.trackingNumber}`);
        await notify(c, o.rows[0].customer_id, 'order_delivered', `Order ${o.rows[0].order_number} delivered`, 'Your order was delivered. Enjoy!', `delivered:${sh.order_id}`);
      }
    }
    return { duplicate: false, applied: true };
  });
}
