-- Repara instalaciones legacy de team_members sin borrar sus filas.
DO $repair$
DECLARE
  member_row RECORD;
  candidate TEXT;
  unique_candidate TEXT;
  suffix INTEGER;
BEGIN
  IF to_regclass('public.team_members') IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'team_members'
       AND column_name = 'slug'
  ) THEN
    ALTER TABLE team_members ADD COLUMN slug TEXT;
  END IF;

  FOR member_row IN
    SELECT id FROM team_members WHERE slug IS NULL OR btrim(slug) = '' ORDER BY id
  LOOP
    candidate := lower(regexp_replace(coalesce(member_row.id::text, ''), '[^a-zA-Z0-9]+', '-', 'g'));
    candidate := trim(both '-' from candidate);
    IF candidate = '' THEN
      candidate := 'integrante';
    END IF;
    candidate := left(candidate, 90);

    unique_candidate := candidate;
    suffix := 2;
    WHILE EXISTS (
      SELECT 1 FROM team_members
       WHERE slug = unique_candidate
         AND id::text <> member_row.id::text
    ) LOOP
      unique_candidate := left(candidate, 80) || '-' || suffix;
      suffix := suffix + 1;
    END LOOP;

    UPDATE team_members
       SET slug = unique_candidate
     WHERE id::text = member_row.id::text;
  END LOOP;

  CREATE UNIQUE INDEX IF NOT EXISTS team_members_slug_key ON team_members(slug);
END
$repair$;
