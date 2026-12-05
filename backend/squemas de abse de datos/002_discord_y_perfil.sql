-- OMEGANETICS · Migración 002 · Vinculación con Discord, avatar elegible y datos de Protocolo Omega.
-- Idempotente: se puede ejecutar en cada arranque. No borra datos.

-- Discord (vinculación obligatoria para editar perfil y acceder a ANXPO World / Protocolo Omega).
ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_id VARCHAR(32);
ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_username VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_avatar_url TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_linked_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_discord_id ON users (discord_id) WHERE discord_id IS NOT NULL;

-- El rol de administrador se asigna por correo verificado (ADMIN_EMAILS), por lo que puede haber varios.
DROP INDEX IF EXISTS uq_only_one_admin;

-- Origen de la foto de perfil: avatar oficial del sitio, foto subida o avatar de Discord.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS avatar_source VARCHAR(10) NOT NULL DEFAULT 'omega';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_avatar_source_check') THEN
    ALTER TABLE profiles ADD CONSTRAINT profiles_avatar_source_check CHECK (avatar_source IN ('omega','custom','discord'));
  END IF;
END $$;

-- ANXPO World
ALTER TABLE shop_items ADD COLUMN IF NOT EXISTS release_date DATE;
ALTER TABLE shop_items ADD COLUMN IF NOT EXISTS storage_keys JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Registros ZX: clave de almacenamiento para poder borrar imágenes.
ALTER TABLE wiki_article_media ADD COLUMN IF NOT EXISTS storage_key JSONB;

-- Protocolo Omega: registro oficial por jugador (listas editadas por el administrador).
CREATE TABLE IF NOT EXISTS omega_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  public_name VARCHAR(100) NOT NULL DEFAULT '',
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  published BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Rangos base.
INSERT INTO ranks (slug, name, rank_order) VALUES
  ('recluta', 'RECLUTA', 1),
  ('bronce', 'BRONCE', 2),
  ('plata', 'PLATA', 3),
  ('oro', 'ORO', 4),
  ('platino', 'PLATINO', 5),
  ('diamante', 'DIAMANTE', 6),
  ('omega', 'OMEGA', 7)
ON CONFLICT (slug) DO NOTHING;
