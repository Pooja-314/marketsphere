-- MarketSphere schema fingerprint (READ-ONLY: catalog SELECTs only, no writes, no locks beyond catalog reads).
-- Safe to run in the Neon SQL Editor. Expected values: db/baseline/expected-schema.v1.json (schema after 001-003).
-- Extension-owned objects (citext/pg_trgm/vector internals) and the schema_migrations bookkeeping table are excluded,
-- so extension versions and migration tracking do not affect the result. Ordering uses COLLATE "C" (locale-independent).
WITH ext_owned AS (
  SELECT objid FROM pg_depend WHERE deptype = 'e'
), rels AS (
  SELECT c.oid, c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname <> 'schema_migrations' AND c.relname NOT LIKE 'schema_migrations%'
    AND c.oid NOT IN (SELECT objid FROM ext_owned)
), items AS (
  SELECT 'extensions'::text AS category, extname::text AS item FROM pg_extension WHERE extname IN ('citext','pg_trgm','vector')
  UNION ALL SELECT 'tables', relname FROM rels WHERE relkind = 'r'
  UNION ALL SELECT 'views', relname FROM rels WHERE relkind IN ('v','m')
  UNION ALL SELECT 'sequences', relname FROM rels WHERE relkind = 'S'
  UNION ALL SELECT 'columns', r.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
           || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
           || COALESCE(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), '')
           || CASE WHEN a.attgenerated = 's' THEN ' GENERATED' ELSE '' END
     FROM rels r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
     LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE r.relkind = 'r'
  UNION ALL SELECT 'constraints', r.relname || ' ' || con.conname || ' ' || pg_get_constraintdef(con.oid)
     FROM pg_constraint con JOIN rels r ON r.oid = con.conrelid WHERE con.contype IN ('p','f','u','c','x')
  UNION ALL SELECT 'indexes', pg_get_indexdef(i.indexrelid)
     FROM pg_index i JOIN rels r ON r.oid = i.indrelid
  UNION ALL SELECT 'triggers', r.relname || ' ' || pg_get_triggerdef(t.oid)
     FROM pg_trigger t JOIN rels r ON r.oid = t.tgrelid WHERE NOT t.tgisinternal
  UNION ALL SELECT 'functions', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') md5=' || md5(p.prosrc)
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.oid NOT IN (SELECT objid FROM ext_owned)
  UNION ALL SELECT 'types', t.typname
     FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public' AND t.typtype IN ('e','d','c') AND t.typrelid = 0 AND t.oid NOT IN (SELECT objid FROM ext_owned)
)
-- @@END_OF_ITEMS_CTE@@  (db/baseline.ts reuses everything above this line to list individual objects; keep the marker)
SELECT category, count(*) AS objects, md5(string_agg(item, E'\n' ORDER BY item COLLATE "C")) AS fingerprint
FROM items GROUP BY category
UNION ALL
SELECT 'documents.access_scope', 1::bigint,
  (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = to_regclass('public.documents') AND conname = 'documents_access_scope_check')
UNION ALL
SELECT 'schema_migrations_present', CASE WHEN to_regclass('public.schema_migrations') IS NULL THEN 0 ELSE 1 END, NULL
UNION ALL
SELECT 'server_version', NULL::bigint, current_setting('server_version')
ORDER BY 1;
