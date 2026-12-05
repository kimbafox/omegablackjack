-- Cada usuario tiene siempre su billetera OmegaCoin.
INSERT INTO omega_wallets (user_id)
SELECT id FROM users
ON CONFLICT (user_id) DO NOTHING;

CREATE OR REPLACE FUNCTION omega_create_wallet() RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO omega_wallets (user_id) VALUES (NEW.id) ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_create_wallet ON users;
CREATE TRIGGER trg_users_create_wallet
  AFTER INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION omega_create_wallet();
