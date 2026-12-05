const crypto = require("crypto");
const { pool } = require("./db");
const mail = require("./mail");

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

async function sendToken(user, purpose) {
  const token = crypto.randomBytes(32).toString("hex");
  await pool.query("DELETE FROM account_tokens WHERE expires_at <= NOW() OR (user_id = $1 AND used_at IS NOT NULL)", [user.id]);
  await pool.query(
    "INSERT INTO account_tokens (user_id, token_hash, purpose, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')",
    [user.id, hashToken(token), purpose]
  );
  try {
    await mail.sendAccountEmail({ to: user.email, token, purpose });
  } catch (error) {
    try {
      await pool.query("DELETE FROM account_tokens WHERE token_hash = $1", [hashToken(token)]);
    } catch (cleanupError) {
      console.error("[cuenta] No se pudo eliminar el token sin enviar:", cleanupError.message);
    }
    throw error;
  }
}

module.exports = { hashToken, sendToken };
