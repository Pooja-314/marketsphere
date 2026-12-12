import type { PoolClient } from 'pg';
import { query } from '../lib/db.js';
import { conflict, notFound } from '../lib/errors.js';
import { inc } from '../lib/metrics.js';

/**
 * Concurrency design (see docs/architecture/concurrency.md):
 *  - Reservation is ONE conditional UPDATE guarded by `on_hand - reserved >= qty` on a row selected FOR UPDATE.
 *    Under READ COMMITTED, a competing transaction blocks on the row lock, then Postgres re-evaluates the
 *    predicate against the committed row: the loser sees 0 rows and gets OUT_OF_STOCK. No oversell is possible.
 *  - CHECK (reserved <= on_hand AND on_hand >= 0) is the storage-level backstop.
 *  - Every movement writes stock_ledger with a UNIQUE idempotency_key, so replays apply at most once.
 *  - Items are locked in variant_id order to avoid deadlocks between multi-line checkouts.
 */
export interface ReserveLine { orderItemId?: string; variantId: string; quantity: number; sku?: string }

export async function pickAndReserve(c: PoolClient, line: ReserveLine, ref: { orderId: string; actorId?: string }) {
  const r = await query<{ warehouse_id: string; on_hand: number; reserved: number }>(
    `WITH target AS (
       SELECT warehouse_id FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id AND w.is_active
       WHERE i.variant_id = $1 AND i.on_hand - i.reserved >= $2
       ORDER BY i.on_hand - i.reserved DESC, i.warehouse_id LIMIT 1 FOR UPDATE OF i)
     UPDATE inventory inv SET reserved = inv.reserved + $2, version = inv.version + 1, updated_at = now()
     FROM target WHERE inv.variant_id = $1 AND inv.warehouse_id = target.warehouse_id AND inv.on_hand - inv.reserved >= $2
     RETURNING inv.warehouse_id, inv.on_hand, inv.reserved`, [line.variantId, line.quantity], c);
  if (!r.rows[0]) {
    const avail = await query<{ available: number }>(
      `SELECT COALESCE(SUM(on_hand - reserved),0)::int AS available FROM inventory WHERE variant_id = $1`, [line.variantId], c);
    inc('ms_reservation_conflicts_total');
    throw conflict('OUT_OF_STOCK', `Sorry — ${line.sku ?? 'this item'} just sold out or has insufficient stock`, {
      variantId: line.variantId, sku: line.sku, requested: line.quantity, available: avail.rows[0].available });
  }
  const row = r.rows[0];
  await ledger(c, { variantId: line.variantId, warehouseId: row.warehouse_id, movement: 'RESERVE', onHandDelta: 0, reservedDelta: line.quantity,
    onHandAfter: row.on_hand, reservedAfter: row.reserved, refType: 'order', refId: ref.orderId, key: `reserve:${line.orderItemId ?? ref.orderId + ':' + line.variantId}`, actorId: ref.actorId });
  inc('ms_reservations_total');
  return row.warehouse_id;
}

async function ledger(c: PoolClient, l: { variantId: string; warehouseId: string; movement: string; onHandDelta: number; reservedDelta: number;
  onHandAfter: number; reservedAfter: number; refType: string; refId: string; key: string; actorId?: string | null }) {
  const r = await query(`INSERT INTO stock_ledger(variant_id, warehouse_id, movement, on_hand_delta, reserved_delta, on_hand_after, reserved_after,
      reference_type, reference_id, idempotency_key, actor_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [l.variantId, l.warehouseId, l.movement, l.onHandDelta, l.reservedDelta, l.onHandAfter, l.reservedAfter, l.refType, l.refId, l.key, l.actorId ?? null], c);
  return r.rowCount === 1;
}

/** Payment captured: convert reservations into sales (on_hand -= q, reserved -= q). Idempotent per reservation. */
export async function commitReservations(c: PoolClient, orderId: string) {
  const res = await query(`SELECT * FROM inventory_reservations WHERE order_id = $1 AND status = 'ACTIVE' ORDER BY variant_id, warehouse_id FOR UPDATE`, [orderId], c);
  for (const rv of res.rows) {
    const u = await query<{ on_hand: number; reserved: number }>(
      `UPDATE inventory SET on_hand = on_hand - $3, reserved = reserved - $3, version = version + 1, updated_at = now()
       WHERE variant_id = $1 AND warehouse_id = $2 RETURNING on_hand, reserved`, [rv.variant_id, rv.warehouse_id, rv.quantity], c);
    await ledger(c, { variantId: rv.variant_id, warehouseId: rv.warehouse_id, movement: 'SALE', onHandDelta: -rv.quantity, reservedDelta: -rv.quantity,
      onHandAfter: u.rows[0].on_hand, reservedAfter: u.rows[0].reserved, refType: 'order', refId: orderId, key: `sale:${rv.id}` });
    await query(`UPDATE inventory_reservations SET status = 'COMMITTED' WHERE id = $1`, [rv.id], c);
  }
  return res.rowCount ?? 0;
}

/** Release ACTIVE reservations (cancel/expiry). Only ACTIVE rows are touched, so a second call is a no-op. */
export async function releaseReservations(c: PoolClient, orderId: string, status: 'RELEASED' | 'EXPIRED') {
  const res = await query(`SELECT * FROM inventory_reservations WHERE order_id = $1 AND status = 'ACTIVE' ORDER BY variant_id, warehouse_id FOR UPDATE`, [orderId], c);
  for (const rv of res.rows) {
    const u = await query<{ on_hand: number; reserved: number }>(
      `UPDATE inventory SET reserved = reserved - $3, version = version + 1, updated_at = now()
       WHERE variant_id = $1 AND warehouse_id = $2 RETURNING on_hand, reserved`, [rv.variant_id, rv.warehouse_id, rv.quantity], c);
    await ledger(c, { variantId: rv.variant_id, warehouseId: rv.warehouse_id, movement: 'RELEASE', onHandDelta: 0, reservedDelta: -rv.quantity,
      onHandAfter: u.rows[0].on_hand, reservedAfter: u.rows[0].reserved, refType: 'order', refId: orderId, key: `release:${rv.id}` });
    await query(`UPDATE inventory_reservations SET status = $2 WHERE id = $1`, [rv.id, status], c);
  }
  return res.rowCount ?? 0;
}

/** Manual stock movement (receipt, damage, cycle count). Rejected if it would drop below reserved units. */
export async function adjustStock(c: PoolClient, a: { variantId: string; warehouseId: string; delta: number; reason: string; reference?: string; actorId: string; key: string }) {
  const dup = await query(`SELECT on_hand_after, reserved_after FROM stock_ledger WHERE idempotency_key = $1`, [a.key], c);
  if (dup.rows[0]) return { duplicate: true, onHand: dup.rows[0].on_hand_after, reserved: dup.rows[0].reserved_after };
  await query(`INSERT INTO inventory(variant_id, warehouse_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [a.variantId, a.warehouseId], c);
  const cur = await query<{ on_hand: number; reserved: number }>(
    `SELECT on_hand, reserved FROM inventory WHERE variant_id = $1 AND warehouse_id = $2 FOR UPDATE`, [a.variantId, a.warehouseId], c);
  if (!cur.rows[0]) throw notFound('Inventory record');
  const next = cur.rows[0].on_hand + a.delta;
  if (next < cur.rows[0].reserved) throw conflict('INSUFFICIENT_STOCK', 'Adjustment would leave less stock than is currently reserved', {
    onHand: cur.rows[0].on_hand, reserved: cur.rows[0].reserved, delta: a.delta });
  const u = await query<{ on_hand: number; reserved: number }>(
    `UPDATE inventory SET on_hand = $3, version = version + 1, updated_at = now() WHERE variant_id = $1 AND warehouse_id = $2 RETURNING on_hand, reserved`,
    [a.variantId, a.warehouseId, next], c);
  await ledger(c, { variantId: a.variantId, warehouseId: a.warehouseId, movement: a.reason, onHandDelta: a.delta, reservedDelta: 0,
    onHandAfter: u.rows[0].on_hand, reservedAfter: u.rows[0].reserved, refType: 'adjustment', refId: a.reference ?? '', key: a.key, actorId: a.actorId });
  return { duplicate: false, onHand: u.rows[0].on_hand, reserved: u.rows[0].reserved };
}

export async function restock(c: PoolClient, i: { variantId: string; warehouseId: string; quantity: number; key: string; refId: string; actorId?: string }) {
  const seen = await query(`SELECT 1 FROM stock_ledger WHERE idempotency_key = $1`, [i.key], c);
  if (seen.rowCount) return false; // already restocked (idempotent)
  const u = await query<{ on_hand: number; reserved: number }>(
    `UPDATE inventory SET on_hand = on_hand + $3, version = version + 1, updated_at = now() WHERE variant_id = $1 AND warehouse_id = $2 RETURNING on_hand, reserved`,
    [i.variantId, i.warehouseId, i.quantity], c);
  if (!u.rows[0]) return false;
  await ledger(c, { variantId: i.variantId, warehouseId: i.warehouseId, movement: 'RETURN_RESTOCK', onHandDelta: i.quantity, reservedDelta: 0,
    onHandAfter: u.rows[0].on_hand, reservedAfter: u.rows[0].reserved, refType: 'return', refId: i.refId, key: i.key, actorId: i.actorId });
  return true;
}
