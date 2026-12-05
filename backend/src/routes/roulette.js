const express = require("express");
const crypto = require("crypto");
const { pool } = require("../db");
const A = require("../auth");
const { httpError } = require("../uploads");
const S = require("../secure");

const router = express.Router();

const SPIN_COST = 2000;
// El correo del propietario se puede cambiar por entorno; solo esa cuenta (con correo verificado) edita premios especiales.
const OWNER_EMAIL = String(process.env.ROULETTE_OWNER_EMAIL || "juegocrisger@gmail.com").trim().toLowerCase();

// weight en décimas de porcentaje; slot = casilla fija (0 = arriba a la derecha del puntero, sentido horario).
const PRIZES = [
  { key: "coins100", slot: 0, weight: 600, amount: 100, title: "+100 OmegaCoin" },
  { key: "lose50", slot: 1, weight: 100, amount: -50, title: "-50 OmegaCoin" },
  { key: "coins500", slot: 2, weight: 200, amount: 500, title: "+500 OmegaCoin" },
  { key: "plata", slot: 3, weight: 30, special: true },
  { key: "coins1000", slot: 4, weight: 50, amount: 1000, title: "+1000 OmegaCoin" },
  { key: "oro", slot: 5, weight: 20, special: true },
  { key: "coins5000", slot: 6, weight: 40, amount: 5000, title: "+5000 OmegaCoin" },
  { key: "omegacoin_oro", slot: 7, weight: 5, special: true }
];
const SPECIAL_SLUGS = PRIZES.filter((p) => p.special).map((p) => p.key);
const DAY_SQL = "(NOW() AT TIME ZONE 'America/La_Paz')::date";

const spinLimiter = A.rateLimit({ windowMs: 60 * 1000, max: 15, key: "roulette-spin" });
const ownerLimiter = A.rateLimit({ windowMs: 60 * 1000, max: 60, key: "roulette-owner" });

const clean = (v, max) => String(v == null ? "" : v).trim().slice(0, max);
const CODE_RE = /^[\x21-\x7E][\x20-\x7E]{1,198}[\x21-\x7E]$/;
const PLATFORM_RE = /^[\p{L}\p{N} .+&-]{2,40}$/u;
const isOwner = (user) => Boolean(user && user.email_verified === true && String(user.email || "").toLowerCase() === OWNER_EMAIL);

function requireOwner(req, res, next) {
  if (!isOwner(req.user)) return res.status(403).json({ error: "Solo el propietario de la ruleta puede hacer esto.", code: "owner_required" });
  next();
}

async function loadSpecials(db) {
  const rows = (await db.query("SELECT slug, title, description FROM roulette_special_prizes")).rows;
  return Object.fromEntries(rows.map((r) => [r.slug, r]));
}

async function freeCodeCounts(db) {
  const rows = (await db.query("SELECT prize_slug, COUNT(*)::int AS n FROM roulette_codes WHERE claimed_by IS NULL GROUP BY prize_slug")).rows;
  return Object.fromEntries(rows.map((r) => [r.prize_slug, r.n]));
}

function describePrizes(specials, counts) {
  const list = PRIZES.map((p) => {
    const info = p.special ? specials[p.key] : null;
    return {
      key: p.key,
      slot: p.slot,
      title: info ? info.title : p.title,
      description: info ? info.description : "",
      amount: p.amount || 0,
      special: Boolean(p.special),
      available: !p.special || (counts[p.key] || 0) > 0,
      weight: p.weight
    };
  });
  const total = list.filter((p) => p.available).reduce((sum, p) => sum + p.weight, 0);
  return list.map(({ weight, ...p }) => ({ ...p, probability: p.available && total ? Math.round((weight / total) * 10000) / 100 : 0 }));
}

function drawWeighted(candidates) {
  const total = candidates.reduce((sum, p) => sum + p.weight, 0);
  let roll = crypto.randomInt(total);
  for (const prize of candidates) {
    if (roll < prize.weight) return prize;
    roll -= prize.weight;
  }
  return candidates[candidates.length - 1];
}

router.get("/roulette/status", A.wrap(async (req, res) => {
  const [specials, counts] = [await loadSpecials(pool), await freeCodeCounts(pool)];
  let balance = null;
  let freeAvailable = false;
  if (req.user) {
    const wallet = await pool.query("SELECT balance FROM omega_wallets WHERE user_id = $1", [req.user.id]);
    balance = wallet.rows[0] ? Number(wallet.rows[0].balance) : 0;
    const used = await pool.query(`SELECT 1 FROM roulette_spins WHERE user_id = $1 AND kind = 'free' AND spin_day = ${DAY_SQL}`, [req.user.id]);
    freeAvailable = used.rowCount === 0;
  }
  res.json({
    cost: SPIN_COST,
    loggedIn: Boolean(req.user),
    emailVerified: Boolean(req.user && req.user.email_verified),
    isOwner: isOwner(req.user),
    balance,
    freeAvailable,
    prizes: describePrizes(specials, counts)
  });
}));

router.post("/roulette/spin", A.requireAuth, spinLimiter, A.wrap(async (req, res) => {
  const mode = req.body && req.body.mode;
  if (mode !== "free" && mode !== "paid") throw httpError(400, "Modo de giro no válido.");
  if (!req.user.email_verified) throw httpError(403, "Verifica tu correo para usar la ruleta.");

  const userId = req.user.id;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO omega_wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
    // El bloqueo de la billetera serializa los giros de un mismo usuario.
    const wallet = (await client.query("SELECT id, balance FROM omega_wallets WHERE user_id = $1 FOR UPDATE", [userId])).rows[0];
    let balance = Number(wallet.balance);
    const day = (await client.query(`SELECT to_char(${DAY_SQL}, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const freeUsed = (await client.query("SELECT 1 FROM roulette_spins WHERE user_id = $1 AND kind = 'free' AND spin_day = $2", [userId, day])).rowCount > 0;

    const move = async (amount, reason) => {
      if (amount === 0) return;
      await client.query("UPDATE omega_wallets SET balance = $2, updated_at = NOW() WHERE id = $1", [wallet.id, balance]);
      await client.query(
        "INSERT INTO omega_movements (wallet_id, amount, balance_after, reason, actor_id) VALUES ($1, $2, $3, $4, NULL)",
        [wallet.id, amount, balance, reason]
      );
    };

    if (mode === "free") {
      if (freeUsed) throw httpError(409, "Ya usaste tu giro gratis de hoy. Vuelve mañana.");
    } else {
      if (balance < SPIN_COST) throw httpError(402, `Necesitas ${SPIN_COST} OmegaCoin para girar.`);
      balance -= SPIN_COST;
      await move(-SPIN_COST, "Kimbin Ruleta: costo del giro");
    }

    const specials = await loadSpecials(client);
    const counts = await freeCodeCounts(client);
    let candidates = PRIZES.filter((p) => !p.special || (counts[p.key] || 0) > 0);
    let prize = null;
    let platform = "";
    while (!prize) {
      const pick = drawWeighted(candidates);
      if (!pick.special) { prize = pick; break; }
      const claimed = await client.query(
        `UPDATE roulette_codes SET claimed_by = $1, claimed_at = NOW()
          WHERE id = (SELECT id FROM roulette_codes WHERE prize_slug = $2 AND claimed_by IS NULL ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING platform`,
        [userId, pick.key]
      );
      if (claimed.rowCount) { prize = pick; platform = claimed.rows[0].platform; break; }
      candidates = candidates.filter((p) => p.key !== pick.key);
    }

    let delta = 0;
    if (prize.special) {
      await move(0, "");
    } else if (prize.amount > 0) {
      delta = prize.amount;
      balance += delta;
      await move(delta, `Kimbin Ruleta: premio ${prize.title}`);
    } else {
      // Nunca queda saldo negativo: solo se descuenta lo que haya.
      delta = -Math.min(balance, Math.abs(prize.amount));
      balance += delta;
      await move(delta, "Kimbin Ruleta: penalización");
    }

    try {
      await client.query(
        "INSERT INTO roulette_spins (user_id, kind, prize_key, delta, spin_day) VALUES ($1, $2, $3, $4, $5)",
        [userId, mode, prize.key, delta - (mode === "paid" ? SPIN_COST : 0), day]
      );
    } catch (error) {
      if (error.code === "23505") throw httpError(409, "Ya usaste tu giro gratis de hoy. Vuelve mañana.");
      throw error;
    }
    const info = prize.special ? specials[prize.key] : null;
    const title = info ? info.title : prize.title;
    const noteBody = prize.special
      ? `Ganaste ${title}${platform ? " (" + platform + ")" : ""}. Tu código está en tu bóveda del perfil.`
      : delta > 0 ? `Ganaste ${delta} OmegaCoin.` : delta < 0 ? `Perdiste ${-delta} OmegaCoin.` : "Esta vez no perdiste nada.";
    await client.query(
      "INSERT INTO user_notifications (user_id, kind, title, body, link) VALUES ($1, 'ruleta', $2, $3, $4)",
      [userId, "Kimbin Ruleta", noteBody, prize.special ? "/perfil#boveda" : "/ruleta"]
    );
    await client.query("COMMIT");

    // El código nunca viaja en esta respuesta: solo se ve dentro de la bóveda con PIN.
    res.json({
      slot: prize.slot,
      prize: { key: prize.key, title, description: info ? info.description : "", amount: delta, special: Boolean(prize.special), platform },
      balance,
      freeAvailable: mode === "free" ? false : !freeUsed
    });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) { /* conexión ya cerrada */ }
    throw error;
  } finally {
    client.release();
  }
}));

const audit = (req, action, detail) =>
  pool.query("INSERT INTO roulette_audit (user_id, action, detail, ip) VALUES ($1, $2, $3, $4)", [req.user.id, action, String(detail).slice(0, 280), String(req.ip || "").slice(0, 64)]).catch(() => {});

const mask = (code) => (code.length <= 4 ? "••••" : code.slice(0, 2) + "•".repeat(Math.min(code.length - 3, 12)) + code.slice(-1));

// ---------- Propietario ----------
router.use("/roulette/owner", A.requireAuth, requireOwner, ownerLimiter);

router.get("/roulette/owner/prizes", A.wrap(async (req, res) => {
  const specials = await loadSpecials(pool);
  const codes = (await pool.query("SELECT id, prize_slug, code, platform, created_at FROM roulette_codes WHERE claimed_by IS NULL ORDER BY created_at LIMIT 600")).rows;
  const claimed = (await pool.query("SELECT prize_slug, COUNT(*)::int AS n FROM roulette_codes WHERE claimed_by IS NOT NULL GROUP BY prize_slug")).rows;
  const claimedBy = Object.fromEntries(claimed.map((r) => [r.prize_slug, r.n]));
  res.json({
    prizes: SPECIAL_SLUGS.map((slug) => ({
      slug,
      title: specials[slug].title,
      description: specials[slug].description,
      claimed: claimedBy[slug] || 0,
      codes: codes.filter((c) => c.prize_slug === slug).map((c) => ({ id: c.id, code: mask(S.open(c.code)), platform: c.platform }))
    }))
  });
}));

router.put("/roulette/owner/prizes/:slug", A.wrap(async (req, res) => {
  if (!SPECIAL_SLUGS.includes(req.params.slug)) throw httpError(404, "Premio no encontrado.");
  const title = clean(req.body.title, 80);
  const description = clean(req.body.description, 280);
  if (title.length < 2) throw httpError(400, "El nombre del premio es muy corto.");
  await pool.query(
    "UPDATE roulette_special_prizes SET title = $2, description = $3, updated_by = $4, updated_at = NOW() WHERE slug = $1",
    [req.params.slug, title, description, req.user.id]
  );
  audit(req, "prize_edit", req.params.slug);
  res.json({ ok: true });
}));

router.post("/roulette/owner/prizes/:slug/codes", A.wrap(async (req, res) => {
  if (!SPECIAL_SLUGS.includes(req.params.slug)) throw httpError(404, "Premio no encontrado.");
  const lines = [...new Set(String(req.body.codes || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];
  if (!lines.length) throw httpError(400, "Escribe al menos un código.");
  if (lines.length > 200) throw httpError(400, "Máximo 200 códigos por vez.");
  if (lines.some((l) => !/^[\x21-\x7E][\x20-\x7E]{1,198}[\x21-\x7E]$/.test(l))) {
    throw httpError(400, "Cada código debe tener entre 3 y 200 caracteres visibles.");
  }
  const platform = clean(req.body.platform, 40);
  if (!/^[\p{L}\p{N} .+&-]{2,40}$/u.test(platform)) throw httpError(400, "Indica la plataforma del código (por ejemplo: Steam, Epic Games, Xbox).");
  if (!S.canStoreSecrets()) throw httpError(503, "Falta configurar ROULETTE_CODE_KEY en el servidor para guardar códigos de forma segura.");
  let added = 0;
  for (const code of lines) {
    const r = await pool.query(
      "INSERT INTO roulette_codes (prize_slug, code, code_hash, platform, created_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
      [req.params.slug, S.seal(code), S.fingerprint(req.params.slug, code), platform, req.user.id]
    );
    added += r.rowCount;
  }
  audit(req, "codes_add", `${req.params.slug}: +${added} (${platform})`);
  res.json({ added });
}));

router.put("/roulette/owner/codes/:id", A.wrap(async (req, res) => {
  if (!A.isUuid(req.params.id)) throw httpError(404, "Código no encontrado.");
  if (!S.canStoreSecrets()) throw httpError(503, "No hay clave de cifrado disponible en el servidor.");
  const current = (await pool.query("SELECT prize_slug FROM roulette_codes WHERE id = $1 AND claimed_by IS NULL", [req.params.id])).rows[0];
  if (!current) throw httpError(404, "Código no encontrado o ya entregado.");
  const code = clean(req.body.code, 200);
  const platform = clean(req.body.platform, 40);
  if (!CODE_RE.test(code)) throw httpError(400, "El código debe tener entre 3 y 200 caracteres visibles.");
  if (!PLATFORM_RE.test(platform)) throw httpError(400, "Indica la plataforma del código.");
  const r = await pool.query(
    "UPDATE roulette_codes SET code = $2, code_hash = $3, platform = $4 WHERE id = $1 AND claimed_by IS NULL",
    [req.params.id, S.seal(code), S.fingerprint(current.prize_slug, code), platform]
  ).catch((error) => { if (error.code === "23505") throw httpError(409, "Ese código ya existe para este premio."); throw error; });
  if (!r.rowCount) throw httpError(404, "Código no encontrado o ya entregado.");
  audit(req, "code_edit", req.params.id);
  res.json({ ok: true });
}));

router.delete("/roulette/owner/codes/:id", A.wrap(async (req, res) => {
  if (!A.isUuid(req.params.id)) throw httpError(404, "Código no encontrado.");
  const r = await pool.query("DELETE FROM roulette_codes WHERE id = $1 AND claimed_by IS NULL", [req.params.id]);
  if (!r.rowCount) throw httpError(404, "Código no encontrado o ya entregado.");
  audit(req, "code_delete", req.params.id);
  res.json({ ok: true });
}));

router.get("/roulette/owner/winners", A.wrap(async (req, res) => {
  const rows = (await pool.query(
    `SELECT u.nickname, s.title, c.platform, c.claimed_at FROM roulette_codes c
       JOIN roulette_special_prizes s ON s.slug = c.prize_slug JOIN users u ON u.id = c.claimed_by
      WHERE c.claimed_by IS NOT NULL ORDER BY c.claimed_at DESC LIMIT 50`
  )).rows;
  res.json({ winners: rows.map((r) => ({ nickname: r.nickname, title: r.title, platform: r.platform, date: r.claimed_at })) });
}));

module.exports = router;
