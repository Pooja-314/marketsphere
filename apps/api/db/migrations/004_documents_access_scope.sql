-- 004: Converge documents.access_scope CHECK across both historical versions of 002_ai.sql.
-- 002_ai.sql was amended in aa86577 to allow 'SELLER_ALL' (seller-wide knowledge, e.g. seller-guide.md).
-- Databases provisioned from the earlier version (34def75) lack it, so ingesting SELLER_ALL documents would fail.
-- Conditional and non-destructive: replaces only this one constraint, only when 'SELLER_ALL' is missing.
-- Existing rows can only hold PUBLIC/SELLER/STAFF (a subset of the new list), so validation cannot fail.
-- On databases that already allow SELLER_ALL this is a no-op.
DO $$
DECLARE current_def TEXT;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO current_def
    FROM pg_constraint
   WHERE conrelid = 'public.documents'::regclass AND conname = 'documents_access_scope_check';

  IF current_def IS NOT NULL AND position('''SELLER_ALL''' IN current_def) > 0 THEN
    RAISE NOTICE '004: documents_access_scope_check already allows SELLER_ALL - no change';
  ELSE
    RAISE NOTICE '004: replacing documents_access_scope_check (was: %)', COALESCE(current_def, '<missing>');
    ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_access_scope_check;
    ALTER TABLE documents ADD CONSTRAINT documents_access_scope_check
      CHECK (access_scope IN ('PUBLIC','SELLER_ALL','SELLER','STAFF'));
  END IF;
END $$;
