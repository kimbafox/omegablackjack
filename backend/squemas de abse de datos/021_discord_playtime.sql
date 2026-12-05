-- Seguimiento opcional de tiempo jugado en Discord (el usuario lo activa y puede borrarlo).
CREATE TABLE IF NOT EXISTS omega_discord_tracking (
  consent_id uuid PRIMARY KEY,
  account_id text UNIQUE NOT NULL,
  discord_id text UNIQUE NOT NULL CHECK (discord_id ~ '^[0-9]{17,20}$'),
  consented_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS omega_discord_playtime (
  consent_id uuid NOT NULL REFERENCES omega_discord_tracking(consent_id) ON DELETE CASCADE,
  game_key text NOT NULL,
  game_name text NOT NULL,
  played_ms bigint NOT NULL CHECK (played_ms > 0),
  PRIMARY KEY (consent_id, game_key)
);
