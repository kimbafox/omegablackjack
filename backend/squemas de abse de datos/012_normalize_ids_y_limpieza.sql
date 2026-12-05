-- Añade identificadores propios a tablas antiguas y elimina estructuras sin uso
-- únicamente cuando están vacías. No borra datos existentes.

ALTER TABLE omega_records
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid();

DO $normalize$
BEGIN
  ALTER TABLE omega_records DROP CONSTRAINT IF EXISTS omega_records_pkey;
  ALTER TABLE omega_records DROP CONSTRAINT IF EXISTS omega_records_user_id_key;
  ALTER TABLE omega_records ADD CONSTRAINT omega_records_user_id_key UNIQUE (user_id);
  ALTER TABLE omega_records ADD CONSTRAINT omega_records_pkey PRIMARY KEY (id);
END
$normalize$;

ALTER TABLE community_directory_house_members
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid();

DO $normalize$
BEGIN
  ALTER TABLE community_directory_house_members
    DROP CONSTRAINT IF EXISTS community_directory_house_members_pkey;
  ALTER TABLE community_directory_house_members
    DROP CONSTRAINT IF EXISTS community_directory_house_members_house_id_member_id_key;
  ALTER TABLE community_directory_house_members
    ADD CONSTRAINT community_directory_house_members_house_id_member_id_key UNIQUE (house_id, member_id);
  ALTER TABLE community_directory_house_members
    ADD CONSTRAINT community_directory_house_members_pkey PRIMARY KEY (id);
END
$normalize$;

DO $normalize$
BEGIN
  IF to_regclass('public.chambaya_apk_chunks') IS NOT NULL THEN
    ALTER TABLE chambaya_apk_chunks
      ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid();
    ALTER TABLE chambaya_apk_chunks
      DROP CONSTRAINT IF EXISTS chambaya_apk_chunks_pkey;
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conrelid = 'chambaya_apk_chunks'::regclass
         AND contype = 'u'
         AND pg_get_constraintdef(oid) LIKE '%(release_id, part)%'
    ) THEN
      ALTER TABLE chambaya_apk_chunks
        ADD CONSTRAINT chambaya_apk_chunks_release_id_part_key UNIQUE (release_id, part);
    END IF;
    ALTER TABLE chambaya_apk_chunks
      ADD CONSTRAINT chambaya_apk_chunks_pkey PRIMARY KEY (id);
  END IF;
END
$normalize$;

DO $cleanup$
DECLARE
  table_name TEXT;
  row_count BIGINT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'event_attendance',
    'tournament_entries',
    'game_activity',
    'tournaments',
    'community_events',
    'wiki_links',
    'media_uploads'
  ]
  LOOP
    IF to_regclass('public.' || table_name) IS NOT NULL THEN
      EXECUTE format('SELECT COUNT(*) FROM %I', table_name) INTO row_count;
      IF row_count = 0 THEN
        EXECUTE format('DROP TABLE %I', table_name);
      END IF;
    END IF;
  END LOOP;
END
$cleanup$;
