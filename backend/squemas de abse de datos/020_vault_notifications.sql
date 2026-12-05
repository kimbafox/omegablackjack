-- Plataforma por código, cifrado en reposo, bóveda personal con PIN, notificaciones y auditoría del propietario.
ALTER TABLE roulette_codes ADD COLUMN IF NOT EXISTS platform VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE roulette_codes ADD COLUMN IF NOT EXISTS code_hash CHAR(64);
ALTER TABLE roulette_codes ALTER COLUMN code TYPE TEXT;
ALTER TABLE roulette_codes DROP CONSTRAINT IF EXISTS roulette_codes_prize_slug_code_key;
CREATE UNIQUE INDEX IF NOT EXISTS ux_roulette_codes_hash ON roulette_codes(prize_slug, code_hash) WHERE code_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_roulette_codes_plain ON roulette_codes(prize_slug, code) WHERE code_hash IS NULL;

CREATE TABLE IF NOT EXISTS user_vaults (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  pin_hash TEXT NOT NULL,
  answer_hash TEXT NOT NULL,
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind VARCHAR(20) NOT NULL,
  title VARCHAR(120) NOT NULL,
  body VARCHAR(280) NOT NULL DEFAULT '',
  link VARCHAR(120),
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_user_notifications_user ON user_notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_user_notifications_created ON user_notifications(created_at);

CREATE TABLE IF NOT EXISTS roulette_audit (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action VARCHAR(40) NOT NULL,
  detail VARCHAR(280) NOT NULL DEFAULT '',
  ip VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
