import { query, tx } from '../lib/db.js';

/** Read-only integrity checks used by ops dashboards, incident runbooks and the nightly worker job. */
export async function reconcile() {
  const [reservedDrift, ledgerDrift, paidNoPayment, paymentNoOrder, negative, staleReservations] = await Promise.all([
    query(`SELECT i.variant_id, i.warehouse_id, i.reserved, COALESCE(r.active,0)::int AS active_reservations
           FROM inventory i LEFT JOIN (SELECT variant_id, warehouse_id, sum(quantity) AS active FROM inventory_reservations WHERE status='ACTIVE' GROUP BY 1,2) r
           USING (variant_id, warehouse_id) WHERE i.reserved <> COALESCE(r.active,0)`),
    query(`SELECT i.variant_id, i.warehouse_id, i.on_hand, l.on_hand_sum FROM inventory i
           JOIN (SELECT variant_id, warehouse_id, sum(on_hand_delta)::int AS on_hand_sum FROM stock_ledger GROUP BY 1,2) l USING (variant_id, warehouse_id)
           WHERE i.on_hand <> l.on_hand_sum`),
    query(`SELECT o.id, o.order_number, o.status FROM orders o WHERE o.status NOT IN ('PENDING_PAYMENT','CANCELLED')
           AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'SUCCEEDED')`),
    query(`SELECT p.id, p.order_id, o.status FROM payments p JOIN orders o ON o.id = p.order_id
           WHERE p.status = 'SUCCEEDED' AND o.status IN ('PENDING_PAYMENT','CANCELLED') AND p.refunded_minor < p.amount_minor`),
    query(`SELECT variant_id, warehouse_id FROM inventory WHERE on_hand < 0 OR reserved < 0 OR reserved > on_hand`),
    query(`SELECT count(*)::int AS n FROM inventory_reservations r JOIN orders o ON o.id = r.order_id
           WHERE r.status='ACTIVE' AND r.expires_at < now() - interval '5 minutes'`)
  ]);
  const issues = {
    reservedDrift: reservedDrift.rows, ledgerDrift: ledgerDrift.rows, paidOrdersWithoutPayment: paidNoPayment.rows,
    capturedPaymentsOnClosedOrders: paymentNoOrder.rows, invalidStockRows: negative.rows, staleActiveReservations: staleReservations.rows[0].n
  };
  const healthy = Object.values(issues).every((v) => (Array.isArray(v) ? v.length === 0 : v === 0));
  return { healthy, checkedAt: new Date().toISOString(), issues };
}

/** Controlled repair: recompute inventory.reserved from ACTIVE reservations (the source of truth). Audited by caller. */
export async function repairReserved() {
  return tx(async (c) => {
    const r = await query(`UPDATE inventory i SET reserved = COALESCE(x.active,0), version = version + 1, updated_at = now()
      FROM (SELECT i2.variant_id, i2.warehouse_id, (SELECT sum(quantity) FROM inventory_reservations r
              WHERE r.status='ACTIVE' AND r.variant_id=i2.variant_id AND r.warehouse_id=i2.warehouse_id)::int AS active FROM inventory i2) x
      WHERE i.variant_id = x.variant_id AND i.warehouse_id = x.warehouse_id AND i.reserved <> COALESCE(x.active,0)
      RETURNING i.variant_id, i.warehouse_id, i.reserved`, [], c);
    return { repaired: r.rows };
  });
}
