import { query, tx } from '../lib/db.js';
import { unprocessable } from '../lib/errors.js';

/**
 * Settle PENDING commissions for orders paid in [start, end]. One settlement per (seller, period) — rerunning the
 * same period returns existing settlements instead of double-paying. Refund reversals are netted out.
 */
export async function runSettlements(periodStart: string, periodEnd: string) {
  if (periodEnd < periodStart) throw unprocessable('INVALID_PERIOD', 'periodEnd must be on/after periodStart');
  return tx(async (c) => {
    // Lock the candidate commission rows first (FOR UPDATE cannot be combined with GROUP BY).
    await query(`SELECT c.id FROM commissions c JOIN order_items oi ON oi.id = c.order_item_id JOIN orders o ON o.id = oi.order_id
      WHERE c.status = 'PENDING' AND o.paid_at::date BETWEEN $1 AND $2 FOR UPDATE OF c`, [periodStart, periodEnd], c);
    const rows = await query(`SELECT c.seller_id, array_agg(c.id) AS ids, sum(c.gross_minor)::bigint AS gross, sum(c.commission_minor)::bigint AS comm,
        sum(c.reversed_minor)::bigint AS rev
      FROM commissions c JOIN order_items oi ON oi.id = c.order_item_id JOIN orders o ON o.id = oi.order_id
      WHERE c.status = 'PENDING' AND o.paid_at::date BETWEEN $1 AND $2 AND o.status NOT IN ('CANCELLED','RETURN_REQUESTED')
      GROUP BY c.seller_id`, [periodStart, periodEnd], c);
    const out = [];
    for (const r of rows.rows) {
      // Reversed amounts are gross refunds; the seller bears them net of the commission share already deducted.
      const refunds = Math.min(r.rev, r.gross - r.comm);
      const s = await query(`INSERT INTO settlements(seller_id, period_start, period_end, gross_minor, commission_minor, refunds_minor, net_minor)
          VALUES ($1,$2,$3,$4,$5,$6,$4::bigint - $5::bigint - $6::bigint) ON CONFLICT (seller_id, period_start, period_end) DO NOTHING RETURNING *`,
        [r.seller_id, periodStart, periodEnd, r.gross, r.comm, refunds], c);
      if (!s.rows[0]) continue;
      await query(`UPDATE commissions SET status = 'SETTLED', settlement_id = $2 WHERE id = ANY($1::uuid[])`, [r.ids, s.rows[0].id], c);
      out.push(s.rows[0]);
    }
    const existing = await query(`SELECT * FROM settlements WHERE period_start = $1 AND period_end = $2 ORDER BY created_at`, [periodStart, periodEnd], c);
    return { created: out.length, settlements: existing.rows };
  });
}
