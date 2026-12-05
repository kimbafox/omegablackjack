const express = require("express");
const bcrypt = require("bcrypt");
const { pool } = require("../db");
const A = require("../auth");
const mail = require("../mail");
const { hashToken, sendToken } = require("../account-tokens");
const { httpError } = require("../uploads");
const { recordFailure } = require("../monitor");

const router = express.Router();
const limiter = A.rateLimit({ windowMs: 15 * 60 * 1000, max: 10, key: "account-tokens" });

function requireServices() {
  if (!pool) throw httpError(503, "La base de datos no está configurada.");
  if (!mail.configured()) throw httpError(503, "El envío de correo no está configurado.");
}

router.post("/account/verification", A.requireAuth, limiter, A.wrap(async (req, res) => {
  requireServices();
  if (req.user.email_verified) return res.json({ message: "Tu correo ya está verificado." });
  await sendToken(req.user, "verify");
  res.json({ message: "Enviamos un enlace de verificación a tu correo." });
}));

router.post("/account/password/request", limiter, A.wrap(async (req, res) => {
  requireServices();
  const email = String(req.body.email || "").trim().toLowerCase().slice(0, 254);
  const result = await pool.query("SELECT id, email FROM users WHERE LOWER(email) = $1 AND is_active AND password_hash IS NOT NULL", [email]);
  if (result.rowCount) {
    try {
      await sendToken(result.rows[0], "reset");
    } catch (error) {
      console.error("[cuenta] No se pudo enviar el correo de recuperación:", error.message);
      recordFailure(503, "No se pudo enviar un correo de recuperación.");
    }
  }
  res.json({ message: "Si existe una cuenta con contraseña, recibirás un enlace de recuperación." });
}));

router.post("/account/token", limiter, A.wrap(async (req, res) => {
  if (!pool) throw httpError(503, "La base de datos no está configurada.");
  const { token, purpose } = req.body;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token) || !["verify", "reset"].includes(purpose)) {
    throw httpError(400, "El enlace no es válido o ha caducado.");
  }
  let passwordHash;
  if (purpose === "reset") {
    const password = String(req.body.password || "");
    if (password.length < 8 || Buffer.byteLength(password) > 72) {
      throw httpError(400, "La contraseña debe tener entre 8 y 72 caracteres.");
    }
    passwordHash = await bcrypt.hash(password, 11);
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT t.user_id FROM account_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = $1 AND t.purpose = $2 AND t.used_at IS NULL
          AND t.expires_at > NOW() AND u.is_active FOR UPDATE OF t, u`,
      [hashToken(token), purpose]
    );
    if (!result.rowCount) throw httpError(400, "El enlace no es válido o ha caducado.");
    const userId = result.rows[0].user_id;
    if (purpose === "verify") {
      await client.query("UPDATE users SET email_verified = TRUE WHERE id = $1", [userId]);
    } else {
      await client.query("UPDATE users SET password_hash = $2, email_verified = TRUE, session_version = session_version + 1 WHERE id = $1", [userId, passwordHash]);
    }
    await client.query("UPDATE account_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL", [userId, purpose]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  res.json({ message: purpose === "verify" ? "Tu correo ha sido verificado." : "Tu contraseña ha sido actualizada. Inicia sesión nuevamente." });
}));

module.exports = router;
