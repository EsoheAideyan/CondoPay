-- One building, one record.
--
-- Before this migration, every tenant registration inserted a NEW building row,
-- so "Sunset Condos" could exist many times (also as "sunset condos",
-- " Sunset  Condos ", ...). This migration:
--   1. normalizes names (trim, collapse repeated whitespace)
--   2. merges case-insensitive duplicates into the OLDEST row of each group
--      (repointing every lease to it)
--   3. deletes the now-unused duplicates
--   4. adds constraints so duplicates / blank names can't come back
--
-- Runs inside a transaction (see scripts/migrate.ts): if any statement fails,
-- nothing is changed. leases.building_id is ON DELETE RESTRICT, so a duplicate
-- that still had a lease attached could never be deleted — the migration would
-- abort instead of losing data.

-- 1. Normalize whitespace
UPDATE buildings
SET name = regexp_replace(btrim(name), '\s+', ' ', 'g')
WHERE name IS DISTINCT FROM regexp_replace(btrim(name), '\s+', ' ', 'g');

-- 2. Repoint leases from duplicates to the kept (oldest) building
WITH ranked AS (
  SELECT id,
         first_value(id) OVER (
           PARTITION BY lower(name)
           ORDER BY created_at, id
         ) AS keep_id
  FROM buildings
)
UPDATE leases l
SET building_id = r.keep_id
FROM ranked r
WHERE l.building_id = r.id
  AND r.id <> r.keep_id;

-- 3. Delete the duplicates (they no longer have leases)
WITH ranked AS (
  SELECT id,
         first_value(id) OVER (
           PARTITION BY lower(name)
           ORDER BY created_at, id
         ) AS keep_id
  FROM buildings
)
DELETE FROM buildings b
USING ranked r
WHERE b.id = r.id
  AND r.id <> r.keep_id;

-- 4. Prevent it from happening again
ALTER TABLE buildings
  ADD CONSTRAINT buildings_name_not_blank CHECK (btrim(name) <> '');

CREATE UNIQUE INDEX buildings_name_unique_ci ON buildings (lower(name));
