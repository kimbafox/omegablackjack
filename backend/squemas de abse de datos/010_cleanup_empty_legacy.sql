-- Elimina únicamente tablas heredadas vacías. Las tablas con datos se conservan.
DO $cleanup$
DECLARE
  table_name TEXT;
  row_count BIGINT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'team_member_workgroup_members',
    'team_member_workgroups',
    'team_workgroup_members',
    'team_member_specialties',
    'team_member_contacts',
    'team_workgroup',
    'team_about',
    'team_members',
    'team_content',
    'chambaya_apk_chunks'
  ]
  LOOP
    IF to_regclass('public.' || table_name) IS NOT NULL THEN
      EXECUTE format('SELECT COUNT(*) FROM %I', table_name) INTO row_count;
      IF row_count = 0 THEN
        BEGIN
          EXECUTE format('DROP TABLE %I', table_name);
          RAISE NOTICE 'Tabla legacy vacía eliminada: %', table_name;
        EXCEPTION
          WHEN dependent_objects_still_exist OR object_in_use THEN
            RAISE NOTICE 'Tabla legacy vacía conservada por dependencias: %', table_name;
        END;
      ELSE
        RAISE NOTICE 'Tabla legacy conservada porque contiene % filas: %', row_count, table_name;
      END IF;
    END IF;
  END LOOP;
END
$cleanup$;

