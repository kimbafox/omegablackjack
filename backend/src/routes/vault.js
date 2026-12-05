const express = require("express");
const { pool } = require("../db");
const A = require("../auth");
const S = require("../secure");
const { httpError } = require("../uploads");

const router = express.Router();
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
const PIN_RE = /^\d{4}$/;

const limiter = A.rateLimit({ windowMs: 60 * 1000, max: 12, key: "vault" });
router.use("/vault", A.requireAuth, limiter);

const str = (v, max) => String(v == null ? "" : v).slice(0, max);

function checkNewPin(pin, confirm) {
  if (!PIN_RE.test(str(pin, 8))) throw httpError(400, "El código debe tener exactamente 4 números.");
  if (pin !== confirm) throw httpError(400, "Los dos códigos no coinciden.");
}

async function getVault(userId) {
  return (await pool.query("SELECT * FROM user_vaults WHERE user_id = $1", [userId])).rows[0] || null;
}

function assertNotLocked(vault) {
  if (vault.locked_until && new Date(vault.locked_until) > new Date()) {
    const mins = Math.ceil((new Date(vault.locked_until) - new Date()) / 60000);
    throw httpError(429, `Bóveda bloqueada por demasiados intentos. Intenta en ${mins} min.`);
  }
}

async function registerFail(userId) {
  await pool.query(
    `UPDATE user_vaults SET
       locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN NOW() + ($3 || ' minutes')::interval ELSE locked_until END,
       failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END
     WHERE user_id = $1`,
    [userId, MAX_FAILS, String(LOCK_MINUTES)]
  );
}

const clearFails = (userId) => pool.query("UPDATE user_vaults SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1", [userId]);

router.get("/vault/status", A.wrap(async (req, res) => {
  const vault = await getVault(req.user.id);
  res.json({
    exists: Boolean(vault),
    locked: Boolean(vault && vault.locked_until && new Date(vault.locked_until) > new Date()),
    question: "¿Cuál es tu cosa más favorita en el mundo?",
    discord: "https://discord.gg/G2EDEKWC9C"
  });
}));

router.post("/vault/create", A.wrap(async (req, res) => {
  if (await getVault(req.user.id)) throw httpError(409, "Ya tienes una bóveda.");
  const { pin, confirmPin } = req.body || {};
  checkNewPin(pin, confirmPin);
  const answer = S.normalizeAnswer(str(req.body.answer, 120));
  if (answer.length < 2) throw httpError(400, "Responde la pregunta de seguridad (obligatoria).");
  await pool.query("INSERT INTO user_vaults (user_id, pin_hash, answer_hash) VALUES ($1, $2, $3)", [req.user.id, S.hashSecret(pin), S.hashSecret(answer)]);
  res.json({ ok: true });
}));

router.post("/vault/open", A.wrap(async (req, res) => {
  const vault = await getVault(req.user.id);
  if (!vault) throw httpError(404, "Aún no creaste tu bóveda.");
  assertNotLocked(vault);
  const pin = str(req.body && req.body.pin, 8);
  if (!PIN_RE.test(pin) || !S.verifySecret(pin, vault.pin_hash)) {
    await registerFail(req.user.id);
    throw httpError(401, "Código incorrecto.");
  }
  await clearFails(req.user.id);
  const rows = (await pool.query(
    `SELECT c.code, c.platform, c.claimed_at, s.title FROM roulette_codes c JOIN roulette_special_prizes s ON s.slug = c.prize_slug
      WHERE c.claimed_by = $1 ORDER BY c.claimed_at DESC LIMIT 100`,
    [req.user.id]
  )).rows;
  res.json({ items: rows.map((r) => ({ title: r.title, platform: r.platform, code: S.open(r.code), date: r.claimed_at })) });
}));

router.post("/vault/pin", A.wrap(async (req, res) => {
  const vault = await getVault(req.user.id);
  if (!vault) throw httpError(404, "Aún no creaste tu bóveda.");
  assertNotLocked(vault);
  const { currentPin, newPin, confirmPin } = req.body || {};
  if (!PIN_RE.test(str(currentPin, 8)) || !S.verifySecret(currentPin, vault.pin_hash)) {
    await registerFail(req.user.id);
    throw httpError(401, "El código actual es incorrecto.");
  }
  checkNewPin(newPin, confirmPin);
  await pool.query("UPDATE user_vaults SET pin_hash = $2, failed_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE user_id = $1", [req.user.id, S.hashSecret(newPin)]);
  res.json({ ok: true });
}));

// Olvidó el código: se restablece solo con la respuesta secreta.
router.post("/vault/reset", A.wrap(async (req, res) => {
  const vault = await getVault(req.user.id);
  if (!vault) throw httpError(404, "Aún no creaste tu bóveda.");
  assertNotLocked(vault);
  const { newPin, confirmPin } = req.body || {};
  const answer = S.normalizeAnswer(str(req.body && req.body.answer, 120));
  if (!answer || !S.verifySecret(answer, vault.answer_hash)) {
    await registerFail(req.user.id);
    throw httpError(401, "Respuesta incorrecta. Si no la recuerdas, contáctanos en el Discord del servidor.");
  }
  checkNewPin(newPin, confirmPin);
  await pool.query("UPDATE user_vaults SET pin_hash = $2, failed_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE user_id = $1", [req.user.id, S.hashSecret(newPin)]);
  res.json({ ok: true });
}));

module.exports = router;
