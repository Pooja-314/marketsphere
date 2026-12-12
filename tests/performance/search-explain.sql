-- "Slow search" investigation on a 50k-product synthetic catalog. Run with psql against a scratch DB that has the schema.
\timing on
INSERT INTO products(seller_id, category_id, title, slug, description, brand)
SELECT (SELECT id FROM sellers ORDER BY random() LIMIT 1), (SELECT id FROM categories ORDER BY random() LIMIT 1),
       'Synthetic ' || (ARRAY['Leather','Linen','Ceramic','Walnut','Brass','Wool','Steel','Silk'])[1 + g % 8] || ' ' ||
       (ARRAY['Wallet','Lamp','Bowl','Chair','Watch','Scarf','Bottle','Notebook'])[1 + (g / 8) % 8] || ' ' || g,
       'synthetic-' || g, 'Generated description number ' || g || ' for load testing search.', 'Brand' || (g % 50)
FROM generate_series(1, 50000) g;
ANALYZE products;
\echo '--- WITH full-text GIN + trigram indexes'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT id FROM products WHERE search_tsv @@ websearch_to_tsquery('simple','ceramic 41234') AND status='ACTIVE' AND deleted_at IS NULL LIMIT 12;
EXPLAIN (ANALYZE, COSTS OFF) SELECT id FROM products WHERE title ILIKE '%bowl 41234%' LIMIT 12;
\echo '--- WITHOUT indexes (simulated regression: index dropped by a bad migration)'
BEGIN;
DROP INDEX products_search_idx; DROP INDEX products_title_trgm_idx;
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) SELECT id FROM products WHERE search_tsv @@ websearch_to_tsquery('simple','ceramic 41234') AND status='ACTIVE' AND deleted_at IS NULL LIMIT 12;
EXPLAIN (ANALYZE, COSTS OFF) SELECT id FROM products WHERE title ILIKE '%bowl 41234%' LIMIT 12;
ROLLBACK;
