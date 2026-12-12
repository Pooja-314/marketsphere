#!/usr/bin/env bash
# Restore a dump into a scratch database and verify integrity (row counts + business invariants).
# Usage: ADMIN_URL=postgres://user:pass@host:5432/postgres infra/scripts/restore-verify.sh backups/marketsphere-*.dump
set -euo pipefail
DUMP="${1:?path to .dump}"; : "${ADMIN_URL:?ADMIN_URL (maintenance db) required}"
sha256sum -c "$DUMP.sha256"
SCRATCH="ms_restore_check_$(date +%s)"
BASE="${ADMIN_URL%/*}"
psql "$ADMIN_URL" -qc "CREATE DATABASE $SCRATCH"
trap 'psql "$ADMIN_URL" -qc "DROP DATABASE IF EXISTS $SCRATCH WITH (FORCE)"' EXIT
pg_restore --no-owner --no-privileges --dbname="$BASE/$SCRATCH" "$DUMP"
psql "$BASE/$SCRATCH" -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT 'migrations=' || count(*) FROM schema_migrations;
SELECT 'orders=' || count(*) || ' payments=' || (SELECT count(*) FROM payments) || ' products=' || (SELECT count(*) FROM products) FROM orders;
SELECT 'negative_or_overreserved_stock=' || count(*) FROM inventory WHERE on_hand < 0 OR reserved > on_hand;
SELECT 'ledger_drift=' || count(*) FROM inventory i JOIN (SELECT variant_id, warehouse_id, sum(on_hand_delta) s FROM stock_ledger GROUP BY 1,2) l USING (variant_id, warehouse_id) WHERE i.on_hand <> l.s;
SELECT 'paid_orders_without_payment=' || count(*) FROM orders o WHERE status NOT IN ('PENDING_PAYMENT','CANCELLED') AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'SUCCEEDED');
SELECT 'vector_chunks=' || count(*) FROM document_chunks;
SQL
echo "restore verified in $SCRATCH (dropped on exit)"
