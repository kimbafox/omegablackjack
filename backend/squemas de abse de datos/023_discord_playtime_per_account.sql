ALTER TABLE omega_discord_tracking DROP CONSTRAINT IF EXISTS omega_discord_tracking_account_id_key;
ALTER TABLE omega_discord_tracking DROP CONSTRAINT IF EXISTS omega_discord_tracking_discord_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS omega_discord_tracking_account_discord_key
  ON omega_discord_tracking (account_id, discord_id);
