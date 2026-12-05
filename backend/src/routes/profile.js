const express = require("express");
const { pool } = require("../db");
const A = require("../auth");
const { makeUpload, assertImage, cleanup, storeFile, httpError } = require("../uploads");
const { avatarFiles, coverFiles, avatarUrl, coverUrl } = require("../assets");
const { RECORD_SELECT, shapeRecord } = require("../omega-data");

const router = express.Router();
const upload = makeUpload({ maxBytes: 5 * 1024 * 1024 });
const avatarFields = upload.none();
const NICKNAME_RE = /^[A-Za-z0-9_]{3,24}$/;
const wordCount = (text) => (String(text).trim().match(/\S+/g) || []).length;
const clean = (v, max) => String(v == null ? "" : v).trim().slice(0, max);

// Todo lo que sea editar el perfil exige sesión.
router.use("/profile", A.requireAuth);

router.get("/profile/options", (req, res) => {
  res.json({ avatars: avatarFiles().map(avatarUrl), covers: coverFiles().map(coverUrl) });
});

// Perfil propio + registro oficial de Protocolo Omega (solo lectura).
router.get("/profile", A.wrap(async (req, res) => {
  const result = await pool.query(`${RECORD_SELECT} WHERE u.id = $1`, [req.user.id]);
  res.json({ user: A.publicUser(req.user), record: shapeRecord(result.rows[0]) });
}));

router.put("/profile/discord-visibility", A.wrap(async (req, res) => {
  if (typeof req.body.public !== "boolean") throw httpError(400, "Indica si quieres mostrar Discord públicamente.");
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const user = await db.query("SELECT discord_id FROM users WHERE id = $1 FOR UPDATE", [req.user.id]);
    if (!user.rowCount) throw httpError(404, "Perfil no encontrado.");
    if (req.body.public && !user.rows[0].discord_id) throw httpError(400, "Vincula Discord antes de mostrarlo públicamente.");
    const result = await db.query(
      "UPDATE profiles SET discord_public = $2, updated_at = NOW() WHERE user_id = $1 RETURNING discord_public",
      [req.user.id, req.body.public]
    );
    if (!result.rowCount) throw httpError(404, "Perfil no encontrado.");
    await db.query("COMMIT");
    res.json({ public: result.rows[0].discord_public });
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}));

// Billetera OmegaCoin propia: saldo y últimos movimientos (solo lectura).
router.get("/profile/wallet", A.wrap(async (req, res) => {
  const wallet = await pool.query("SELECT id, balance FROM omega_wallets WHERE user_id = $1", [req.user.id]);
  if (!wallet.rows[0]) return res.json({ balance: 0, movements: [] });
  const moves = await pool.query(
    "SELECT amount, balance_after, reason, created_at FROM omega_movements WHERE wallet_id = $1 ORDER BY created_at DESC LIMIT 5",
    [wallet.rows[0].id]
  );
  res.json({
    balance: Number(wallet.rows[0].balance),
    movements: moves.rows.map((m) => ({ amount: Number(m.amount), balanceAfter: Number(m.balance_after), reason: m.reason, date: m.created_at }))
  });
}));

router.put("/profile", A.wrap(async (req, res) => {
  const nickname = clean(req.body.nickname, 24);
  const firstName = clean(req.body.firstName, 80);
  const lastName = clean(req.body.lastName, 100);
  const description = String(req.body.description == null ? "" : req.body.description).trim();
  const country = clean(req.body.country, 100);

  if (!NICKNAME_RE.test(nickname)) throw httpError(400, "El nickname debe tener entre 3 y 24 caracteres: letras, números o guion bajo.");
  if (!firstName || !lastName) throw httpError(400, "Indica tu nombre y apellidos.");
  if (wordCount(description) > 200) throw httpError(400, "La descripción no puede superar 200 palabras.");
  if (description.length > 2500) throw httpError(400, "La descripción es demasiado larga.");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE users SET nickname = $2 WHERE id = $1", [req.user.id, nickname]);
    await client.query(
      `UPDATE profiles SET first_name = $2, last_name = $3, description = $4, country = NULLIF($5, ''), updated_at = NOW()
        WHERE user_id = $1`,
      [req.user.id, firstName, lastName, description, country]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") throw httpError(409, "Ese nickname ya está en uso.");
    throw error;
  } finally {
    client.release();
  }
  res.json({ user: A.publicUser(await A.loadUserById(req.user.id)) });
}));

router.put("/profile/avatar", (req, res, next) => {
  avatarFields(req, res, (error) => {
    if (error && error.code === "LIMIT_UNEXPECTED_FILE") return next(httpError(400, "Solo se permiten avatares oficiales o de Discord."));
    next(error);
  });
}, A.wrap(async (req, res) => {
  const source = clean(req.body.source, 10);
  if (source === "discord") {
    if (!req.user.discord_avatar_url) throw httpError(400, "No hay avatar de Discord disponible.");
    await pool.query("UPDATE profiles SET avatar_source = 'discord', updated_at = NOW() WHERE user_id = $1", [req.user.id]);
  } else if (source === "omega") {
    const file = clean(req.body.file, 60);
    if (!avatarFiles().includes(file)) throw httpError(400, "El avatar seleccionado no existe.");
    await pool.query("UPDATE profiles SET avatar_source = 'omega', avatar_url = $2, updated_at = NOW() WHERE user_id = $1", [req.user.id, avatarUrl(file)]);
  } else {
    throw httpError(400, "Solo se permiten avatares oficiales o de Discord.");
  }
  res.json({ user: A.publicUser(await A.loadUserById(req.user.id)) });
}));

router.put("/profile/cover", upload.single("cover"), A.wrap(async (req, res) => {
  try {
    let url;
    if (req.file) {
      const kind = assertImage(req.file);
      url = (await storeFile(req.file, { folder: "covers", ext: kind })).url;
    } else {
      const file = clean(req.body.file, 60);
      if (!coverFiles().includes(file)) throw httpError(400, "La portada seleccionada no existe.");
      url = coverUrl(file);
    }
    await pool.query("UPDATE profiles SET cover_url = $2, updated_at = NOW() WHERE user_id = $1", [req.user.id, url]);
    res.json({ user: A.publicUser(await A.loadUserById(req.user.id)) });
  } finally {
    cleanup(req.file);
  }
}));

module.exports = router;
