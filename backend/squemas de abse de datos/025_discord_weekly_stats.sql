CREATE TABLE IF NOT EXISTS omega_discord_weekly_games (
  guild_id text NOT NULL,
  consent_id uuid NOT NULL REFERENCES omega_discord_tracking(consent_id) ON DELETE CASCADE,
  week_start date NOT NULL,
  game_key text NOT NULL,
  game_name text NOT NULL,
  played_ms bigint NOT NULL CHECK (played_ms > 0),
  PRIMARY KEY (guild_id, consent_id, week_start, game_key)
);

CREATE TABLE IF NOT EXISTS omega_discord_weekly_players (
  guild_id text NOT NULL,
  consent_id uuid NOT NULL REFERENCES omega_discord_tracking(consent_id) ON DELETE CASCADE,
  week_start date NOT NULL,
  played_ms bigint NOT NULL CHECK (played_ms > 0),
  PRIMARY KEY (guild_id, consent_id, week_start)
);

CREATE TABLE IF NOT EXISTS omega_discord_guild_stats (
  guild_id text PRIMARY KEY,
  member_count integer NOT NULL CHECK (member_count >= 0),
  updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS omega_discord_weekly_games_week_idx ON omega_discord_weekly_games (guild_id, week_start);
CREATE INDEX IF NOT EXISTS omega_discord_weekly_players_week_idx ON omega_discord_weekly_players (guild_id, week_start);

INSERT INTO omega_discord_tracking (consent_id, account_id, discord_id)
SELECT gen_random_uuid(), u.id::text, u.discord_id::text
  FROM users u WHERE u.is_active AND u.discord_id::text ~ '^[0-9]{17,20}$'
ON CONFLICT (account_id, discord_id) DO NOTHING;
