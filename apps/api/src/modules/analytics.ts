import { Router } from 'express';
import { query } from '../lib/db.js';
import { ah, ok } from '../lib/http.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { reconcile } from '../services/reconciliation.js';

/** Every figure here is computed from live tables — no fabricated statistics. */
export const analyticsRouter = Router();
const PAID = `o.paid_at IS NOT NULL AND o.status <> 'CANCELLED'`;
const days = (n: number) => `(SELECT g::date AS d FROM generate_series(current_date - ${n - 1}, current_date, interval '1 day') g) AS series`;

analyticsRouter.get('/admin/analytics/overview', authenticate, requirePermission('analytics:marketplace'), ah(async (_req, res) => {
  const [kpi, revenue, customers, status, categories, sellers, alerts, ai, health] = await Promise.all([
    query(`SELECT COALESCE(sum(o.total_minor) FILTER (WHERE ${PAID}),0)::bigint AS gmv_minor,
        COALESCE(sum(o.refunded_minor),0)::bigint AS refunds_minor, count(*) FILTER (WHERE ${PAID})::int AS paid_orders, count(*)::int AS all_orders,
        (SELECT count(*) FROM sellers WHERE status = 'APPROVED')::int AS active_sellers,
        (SELECT count(*) FROM users WHERE role = 'CUSTOMER' AND deleted_at IS NULL)::int AS customers,
        (SELECT count(*) FROM users WHERE role = 'CUSTOMER' AND created_at > now() - interval '30 days')::int AS new_customers_30d,
        (SELECT COALESCE(sum(commission_minor),0) FROM commissions)::bigint AS commission_minor,
        COALESCE(avg(o.total_minor) FILTER (WHERE ${PAID}),0)::bigint AS aov_minor FROM orders o`),
    query(`SELECT d::text AS day, COALESCE(sum(o.total_minor),0)::bigint AS revenue_minor, count(o.id)::int AS orders,
        COALESCE(sum(c.cm),0)::bigint AS commission_minor
      FROM ${days(30)} LEFT JOIN orders o ON o.paid_at::date = d AND o.status <> 'CANCELLED'
      LEFT JOIN LATERAL (SELECT sum(cm.commission_minor) AS cm FROM commissions cm JOIN order_items oi ON oi.id = cm.order_item_id WHERE oi.order_id = o.id) c ON true
      GROUP BY d ORDER BY d`),
    query(`SELECT d::text AS day, count(u.id)::int AS signups FROM ${days(30)} LEFT JOIN users u ON u.created_at::date = d AND u.role = 'CUSTOMER' GROUP BY d ORDER BY d`),
    query(`SELECT status, count(*)::int AS n FROM orders GROUP BY status ORDER BY n DESC`),
    query(`SELECT c.name, COALESCE(x.revenue_minor,0)::bigint AS revenue_minor, COALESCE(x.units,0)::int AS units FROM categories c
      LEFT JOIN (SELECT p.category_id, sum(oi.line_total_minor) AS revenue_minor, sum(oi.quantity) AS units FROM order_items oi
        JOIN orders o ON o.id = oi.order_id AND ${PAID} JOIN products p ON p.id = oi.product_id GROUP BY p.category_id) x ON x.category_id = c.id
      ORDER BY revenue_minor DESC, c.name LIMIT 8`),
    query(`SELECT s.business_name AS name, COALESCE(x.revenue_minor,0)::bigint AS revenue_minor, COALESCE(x.orders,0)::int AS orders, COALESCE(x.commission_minor,0)::bigint AS commission_minor
      FROM sellers s LEFT JOIN (SELECT oi.seller_id, sum(oi.line_total_minor) AS revenue_minor, count(DISTINCT o.id) AS orders, sum(cm.commission_minor) AS commission_minor
        FROM order_items oi JOIN orders o ON o.id = oi.order_id AND ${PAID} LEFT JOIN commissions cm ON cm.order_item_id = oi.id GROUP BY oi.seller_id) x ON x.seller_id = s.id
      ORDER BY revenue_minor DESC, s.business_name LIMIT 8`),
    query(`SELECT (SELECT count(*) FROM seller_applications WHERE status = 'PENDING')::int AS pending_applications,
        (SELECT count(*) FROM disputes WHERE status IN ('OPEN','INVESTIGATING'))::int AS open_disputes,
        (SELECT count(*) FROM inventory WHERE on_hand - reserved <= low_stock_threshold)::int AS low_stock_skus,
        (SELECT count(*) FROM failed_jobs WHERE resolved_at IS NULL)::int AS failed_jobs,
        (SELECT count(*) FROM outbox_events WHERE status = 'PENDING' AND created_at < now() - interval '5 minutes')::int AS stuck_outbox,
        (SELECT count(*) FROM returns WHERE status = 'REQUESTED')::int AS pending_returns`),
    query(`SELECT count(*)::int AS requests, count(*) FILTER (WHERE status <> 'OK')::int AS degraded, COALESCE(avg(latency_ms),0)::int AS avg_latency_ms,
        COALESCE(sum(input_tokens + output_tokens),0)::bigint AS tokens FROM ai_requests WHERE created_at > now() - interval '24 hours'`),
    reconcile()
  ]);
  ok(res, { kpis: kpi.rows[0], revenueByDay: revenue.rows, customersByDay: customers.rows, ordersByStatus: status.rows, topCategories: categories.rows,
    topSellers: sellers.rows, alerts: alerts.rows[0], ai: ai.rows[0], health: { reconciliationHealthy: health.healthy, issues: health.issues } });
}));

analyticsRouter.get('/seller/analytics', authenticate, requirePermission('analytics:seller'), ah(async (req, res) => {
  const sid = req.user!.sellerId;
  const [kpi, revenue, top, status, inv] = await Promise.all([
    query(`SELECT COALESCE(sum(c.gross_minor),0)::bigint AS gross_minor, COALESCE(sum(c.commission_minor),0)::bigint AS commission_minor,
        COALESCE(sum(c.net_minor - c.reversed_minor),0)::bigint AS net_minor, COALESCE(sum(c.reversed_minor),0)::bigint AS refunds_minor,
        COALESCE(sum(c.net_minor) FILTER (WHERE c.status = 'PENDING'),0)::bigint AS unsettled_minor,
        (SELECT count(DISTINCT oi.order_id) FROM order_items oi WHERE oi.seller_id = $1)::int AS orders,
        (SELECT count(*) FROM products WHERE seller_id = $1 AND deleted_at IS NULL)::int AS products FROM commissions c WHERE c.seller_id = $1`, [sid]),
    query(`SELECT d::text AS day, COALESCE(sum(oi.line_total_minor),0)::bigint AS revenue_minor, COALESCE(sum(oi.quantity),0)::int AS units
      FROM ${days(30)} LEFT JOIN orders o ON o.paid_at::date = d AND o.status <> 'CANCELLED' LEFT JOIN order_items oi ON oi.order_id = o.id AND oi.seller_id = $1
      GROUP BY d ORDER BY d`, [sid]),
    query(`SELECT oi.product_title AS title, sum(oi.quantity)::int AS units, sum(oi.line_total_minor)::bigint AS revenue_minor
      FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.seller_id = $1 AND ${PAID} GROUP BY oi.product_title ORDER BY revenue_minor DESC LIMIT 6`, [sid]),
    query(`SELECT o.status, count(DISTINCT o.id)::int AS n FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE oi.seller_id = $1 GROUP BY o.status`, [sid]),
    query(`SELECT count(*) FILTER (WHERE i.on_hand - i.reserved > i.low_stock_threshold)::int AS healthy,
        count(*) FILTER (WHERE i.on_hand - i.reserved BETWEEN 1 AND i.low_stock_threshold)::int AS low,
        count(*) FILTER (WHERE i.on_hand - i.reserved <= 0)::int AS out_of_stock, COALESCE(sum(i.reserved),0)::int AS reserved_units
      FROM inventory i JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id WHERE p.seller_id = $1 AND p.deleted_at IS NULL`, [sid])
  ]);
  ok(res, { kpis: kpi.rows[0], revenueByDay: revenue.rows, topProducts: top.rows, ordersByStatus: status.rows, inventoryHealth: inv.rows[0] });
}));

analyticsRouter.get('/warehouse/overview', authenticate, requirePermission('order:fulfil'), ah(async (_req, res) => {
  const [stock, low, queue, shipments, movement, reservations] = await Promise.all([
    query(`SELECT w.code, w.name, COALESCE(sum(i.on_hand),0)::int AS on_hand, COALESCE(sum(i.reserved),0)::int AS reserved,
        count(*) FILTER (WHERE i.on_hand - i.reserved <= 0)::int AS out_of_stock FROM warehouses w LEFT JOIN inventory i ON i.warehouse_id = w.id GROUP BY w.code, w.name ORDER BY w.code`),
    query(`SELECT v.sku, p.title, w.code AS warehouse_code, i.on_hand, i.reserved, i.on_hand - i.reserved AS available, i.low_stock_threshold, i.variant_id, i.warehouse_id
      FROM inventory i JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id JOIN warehouses w ON w.id = i.warehouse_id
      WHERE i.on_hand - i.reserved <= i.low_stock_threshold AND p.deleted_at IS NULL ORDER BY available, v.sku LIMIT 20`),
    query(`SELECT o.id, o.order_number, o.status, o.paid_at, sum(oi.quantity - oi.fulfilled_qty)::int AS units_left, count(oi.id)::int AS lines
      FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.status IN ('PAID','PROCESSING','PARTIALLY_SHIPPED')
      GROUP BY o.id HAVING sum(oi.quantity - oi.fulfilled_qty) > 0 ORDER BY o.paid_at LIMIT 50`),
    query(`SELECT status, count(*)::int AS n FROM shipments GROUP BY status`),
    query(`SELECT d::text AS day, COALESCE(sum(l.on_hand_delta) FILTER (WHERE l.on_hand_delta > 0),0)::int AS inbound,
        COALESCE(-sum(l.on_hand_delta) FILTER (WHERE l.on_hand_delta < 0),0)::int AS outbound
      FROM ${days(14)} LEFT JOIN stock_ledger l ON l.created_at::date = d GROUP BY d ORDER BY d`),
    query(`SELECT count(*)::int AS active, COALESCE(sum(quantity),0)::int AS units, min(expires_at) AS next_expiry FROM inventory_reservations WHERE status = 'ACTIVE'`)
  ]);
  ok(res, { warehouses: stock.rows, lowStock: low.rows, fulfilmentQueue: queue.rows, shipmentsByStatus: shipments.rows, movementByDay: movement.rows, reservations: reservations.rows[0] });
}));

analyticsRouter.get('/support/overview', authenticate, requirePermission('return:review'), ah(async (_req, res) => {
  const [kpi, returns, recent, resolution] = await Promise.all([
    query(`SELECT (SELECT count(*) FROM support_tickets WHERE status <> 'RESOLVED')::int AS open_tickets,
        (SELECT count(*) FROM disputes WHERE status IN ('OPEN','INVESTIGATING'))::int AS open_disputes,
        (SELECT count(*) FROM returns WHERE status IN ('REQUESTED','APPROVED','RECEIVED'))::int AS open_returns,
        (SELECT COALESCE(sum(amount_minor),0) FROM refunds WHERE status = 'SUCCEEDED' AND created_at > now() - interval '30 days')::bigint AS refunds_30d_minor,
        (SELECT count(*) FROM human_approvals WHERE status = 'PENDING')::int AS pending_ai_approvals`),
    query(`SELECT status, count(*)::int AS n FROM returns GROUP BY status`),
    query(`SELECT o.order_number, o.status, o.total_minor, o.created_at, u.full_name FROM orders o JOIN users u ON u.id = o.customer_id ORDER BY o.created_at DESC LIMIT 8`),
    query(`SELECT COALESCE(round(avg(extract(epoch FROM resolved_at - created_at) / 3600)::numeric, 1), 0)::float AS avg_resolution_hours,
        count(*) FILTER (WHERE resolved_at > now() - interval '7 days')::int AS resolved_7d FROM support_tickets WHERE resolved_at IS NOT NULL`)
  ]);
  ok(res, { kpis: { ...kpi.rows[0], ...resolution.rows[0] }, returnsByStatus: returns.rows, recentOrders: recent.rows });
}));

analyticsRouter.get('/notifications', authenticate, ah(async (req, res) => {
  ok(res, (await query(`SELECT id, template, subject, body, status, read_at, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30`, [req.user!.id])).rows);
}));
analyticsRouter.post('/notifications/:id/read', authenticate, ah(async (req, res) => {
  await query(`UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL`, [req.params.id, req.user!.id]);
  ok(res, { read: true });
}));
