-- No modifica ni elimina cuentas existentes.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM users GROUP BY LOWER(nickname) HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Hay nicknames duplicados (sin distinguir mayúsculas). Resuélvelos antes de iniciar la aplicación.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_nickname_ci ON users (LOWER(nickname));
