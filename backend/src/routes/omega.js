const express = require("express");
const { pool } = require("../db");
const A = require("../auth");
const { httpError } = require("../uploads");
const { RECORD_SELECT, shapeRecord, summarizeGames } = require("../omega-data");

const router = express.Router();

// Protocolo Omega está disponible para cualquier usuario autenticado.
router.use("/omega", A.requireAuth);

const PUBLIC_FIELDS = ["uid", "nickname", "name", "rank", "bio", "avatar", "team", "teamLogo", "points", "coins", "hours", "games", "recent", "events", "tournaments", "activity", "opinion"];

router.get("/omega/discover", A.wrap(async (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 60) : "";
  const result = await pool.query(`${RECORD_SELECT}
    WHERE u.is_active AND orr.published
      AND ($1 = '' OR POSITION(LOWER($1) IN LOWER(u.nickname)) > 0
        OR POSITION(LOWER($1) IN LOWER(COALESCE(orr.public_name, ''))) > 0
        OR POSITION(LOWER($1) IN LOWER(COALESCE(t.name, ''))) > 0)
    ORDER BY CASE WHEN $1 = '' THEN RANDOM() ELSE 0 END, LOWER(u.nickname) LIMIT 20`, [query]);
  const players = result.rows.map((row) => {
    const record = shapeRecord(row);
    return { uid: record.uid, nickname: record.nickname, rank: record.rank, avatar: record.avatar, team: record.team, hours: record.hours };
  });
  res.json({ players });
}));

router.get("/omega/games", A.wrap(async (req, res) => {
  const result = await pool.query(`
    SELECT u.id, u.nickname, orr.data
      FROM omega_records orr JOIN users u ON u.id = orr.user_id
     WHERE u.is_active AND orr.published`);
  res.json(summarizeGames(result.rows));
}));

router.get("/omega/ranking", A.wrap(async (req, res) => {
  const result = await pool.query(`${RECORD_SELECT} WHERE u.is_active AND orr.published ORDER BY COALESCE(rs.points, 0) DESC, LOWER(u.nickname) ASC LIMIT 500`);
  const players = result.rows.map((row) => {
    const record = shapeRecord(row);
    return {
      uid: record.uid, nickname: record.nickname, name: record.name, rank: record.rank, avatar: record.avatar,
      team: record.team, teamLogo: record.teamLogo, points: record.points, hours: record.hours
    };
  });
  res.json({ players });
}));

router.get("/omega/me", A.wrap(async (req, res) => {
  const result = await pool.query(`${RECORD_SELECT} WHERE u.id = $1`, [req.user.id]);
  res.json({ record: shapeRecord(result.rows[0]) });
}));

router.get("/omega/player/:id", A.wrap(async (req, res) => {
  if (!A.isUuid(req.params.id)) throw httpError(404, "Expediente no encontrado.");
  const result = await pool.query(`${RECORD_SELECT} WHERE u.id = $1 AND u.is_active`, [req.params.id]);
  const row = result.rows[0];
  const canSee = row && (row.published === true || row.id === req.user.id || req.user.role === "administrador");
  if (!canSee) throw httpError(404, "Este expediente no está publicado.");
  const record = shapeRecord(row);
  const out = {};
  for (const key of PUBLIC_FIELDS) out[key] = record[key];
  out.published = record.published;
  res.json({ record: out });
}));

// ---------- Administración ----------
router.use("/omega/admin", A.requireAdmin);

router.get("/omega/admin/users", A.wrap(async (req, res) => {
  const q = `%${String(req.query.q || "").trim().toLowerCase().slice(0, 60)}%`;
  const result = await pool.query(
    `SELECT u.id, u.nickname, u.email, u.discord_username, r.name AS rank_name
       FROM users u LEFT JOIN profiles p ON p.user_id = u.id LEFT JOIN ranks r ON r.id = p.rank_id
      WHERE u.is_active AND (LOWER(u.nickname) LIKE $1 OR LOWER(u.email) LIKE $1 OR LOWER(COALESCE(u.discord_username, '')) LIKE $1)
      ORDER BY LOWER(u.nickname) LIMIT 200`,
    [q]
  );
  res.json({ users: result.rows.map((u) => ({ id: u.id, nickname: u.nickname, email: u.email, discord: u.discord_username || "", rank: u.rank_name || "RECLUTA" })) });
}));

router.get("/omega/admin/users/:id", A.wrap(async (req, res) => {
  if (!A.isUuid(req.params.id)) throw httpError(404, "Usuario no encontrado.");
  const result = await pool.query(`${RECORD_SELECT} WHERE u.id = $1`, [req.params.id]);
  if (!result.rowCount) throw httpError(404, "Usuario no encontrado.");
  res.json({ record: shapeRecord(result.rows[0]) });
}));

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const text = (v, max) => String(v == null ? "" : v).trim().slice(0, max);

function parseList(value, max, mapper) {
  if (!Array.isArray(value)) return [];
  if (value.length > max) throw httpError(400, `Máximo ${max} registros por lista.`);
  return value.map(mapper);
}

function checkDate(value) {
  const date = text(value, 10);
  if (!DATE_RE.test(date) || Number.isNaN(Date.parse(date))) throw httpError(400, "Usa fechas válidas con formato AAAA-MM-DD.");
  return date;
}

function checkAmount(value, label) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || n > 1_000_000_000) throw httpError(400, `${label}: entero entre 0 y 1.000.000.000.`);
  return n;
}

function checkLogo(value) {
  const logo = text(value, 500);
  if (logo && !/^(https:\/\/|\/assets\/)/.test(logo)) throw httpError(400, "Logo de equipo: usa /assets/... o una URL https://.");
  return logo;
}

function parseBody(body) {
  const games = parseList(body.games, 200, (g) => {
    const name = text(g.name, 100);
    const hours = Number(g.hours);
    if (!name || !Number.isFinite(hours) || hours < 0 || hours > 1_000_000) throw httpError(400, "Juegos: nombre y horas entre 0 y 1.000.000.");
    return { name, hours };
  });
  const recent = parseList(body.recent, 100, (x) => ({ name: text(x.name, 100), date: checkDate(x.date) }));
  const events = parseList(body.events, 200, (x) => ({ name: text(x.name, 120), date: checkDate(x.date), status: text(x.status, 30) || "ASISTIÓ" }));
  const tournaments = parseList(body.tournaments, 200, (x) => ({ name: text(x.name, 120), place: text(x.place, 60) || "PARTICIPANTE", date: checkDate(x.date) }));
  const activity = parseList(body.activity, 200, (x) => ({ text: text(x.text, 200), date: checkDate(x.date) }));
  for (const item of [...recent, ...events, ...tournaments]) if (!item.name) throw httpError(400, "Cada registro necesita un nombre.");
  for (const item of activity) if (!item.text) throw httpError(400, "Cada actividad necesita una descripción.");
  return {
    rank: text(body.rank, 30).toUpperCase(),
    coins: checkAmount(body.coins, "OmegaCoin"),
    points: checkAmount(body.points, "Puntos"),
    team: text(body.team, 70),
    teamLogo: checkLogo(body.teamLogo),
    publicName: text(body.name, 100),
    published: body.published === true || body.published === "true",
    opinion: text(body.opinion, 1200),
    lists: { games, recent, events, tournaments, activity }
  };
}

async function saveRecord(client, userId, actorId, input) {
  const rank = await client.query("SELECT id FROM ranks WHERE name = $1", [input.rank]);
  if (!rank.rowCount) throw httpError(400, "Rango no válido.");
  await client.query("UPDATE profiles SET rank_id = $2, updated_at = NOW() WHERE user_id = $1", [userId, rank.rows[0].id]);

  await client.query("INSERT INTO omega_wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
  const wallet = await client.query("SELECT id, balance FROM omega_wallets WHERE user_id = $1 FOR UPDATE", [userId]);
  const delta = input.coins - Number(wallet.rows[0].balance);
  if (delta !== 0) {
    await client.query("UPDATE omega_wallets SET balance = $2, updated_at = NOW() WHERE id = $1", [wallet.rows[0].id, input.coins]);
    await client.query(
      "INSERT INTO omega_movements (wallet_id, amount, balance_after, reason, actor_id) VALUES ($1, $2, $3, $4, $5)",
      [wallet.rows[0].id, delta, input.coins, "Ajuste del administrador", actorId]
    );
  }

  await client.query(
    `INSERT INTO ranking_scores (user_id, points, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET points = EXCLUDED.points, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [userId, input.points, actorId]
  );

  if (input.team) {
    const team = await client.query(
      `INSERT INTO teams (name, logo_url, created_by) VALUES ($1, NULLIF($2, ''), $3)
       ON CONFLICT (name) DO UPDATE SET logo_url = COALESCE(NULLIF($2, ''), teams.logo_url)
       RETURNING id`,
      [input.team, input.teamLogo, actorId]
    );
    await client.query(
      `INSERT INTO omega_team_members (team_id, user_id) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET team_id = EXCLUDED.team_id`,
      [team.rows[0].id, userId]
    );
  } else {
    await client.query("DELETE FROM omega_team_members WHERE user_id = $1", [userId]);
  }

  if (input.opinion) {
    await client.query(
      `INSERT INTO admin_reviews (user_id, author_id, body) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET author_id = EXCLUDED.author_id, body = EXCLUDED.body, updated_at = NOW()`,
      [userId, actorId, input.opinion]
    );
  } else {
    await client.query("DELETE FROM admin_reviews WHERE user_id = $1", [userId]);
  }

  await client.query(
    `INSERT INTO omega_records (user_id, public_name, data, published, updated_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id) DO UPDATE SET public_name = EXCLUDED.public_name, data = EXCLUDED.data,
       published = EXCLUDED.published, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [userId, input.publicName, JSON.stringify(input.lists), input.published, actorId]
  );
  await client.query(
    "INSERT INTO audit_logs (actor_id, action, entity, entity_id) VALUES ($1, 'omega.record.save', 'omega_records', $2)",
    [actorId, userId]
  );
}

async function inTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await fn(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

router.put("/omega/admin/users/:id", A.wrap(async (req, res) => {
  if (!A.isUuid(req.params.id)) throw httpError(404, "Usuario no encontrado.");
  const input = parseBody(req.body || {});
  const exists = await pool.query("SELECT 1 FROM users WHERE id = $1", [req.params.id]);
  if (!exists.rowCount) throw httpError(404, "Usuario no encontrado.");
  await inTransaction((client) => saveRecord(client, req.params.id, req.user.id, input));
  const result = await pool.query(`${RECORD_SELECT} WHERE u.id = $1`, [req.params.id]);
  res.json({ record: shapeRecord(result.rows[0]) });
}));

router.post("/omega/admin/users/:id/reset", A.wrap(async (req, res) => {
  if (!A.isUuid(req.params.id)) throw httpError(404, "Usuario no encontrado.");
  const current = await pool.query(`${RECORD_SELECT} WHERE u.id = $1`, [req.params.id]);
  if (!current.rowCount) throw httpError(404, "Usuario no encontrado.");
  const row = current.rows[0];
  const input = {
    rank: row.rank_name || "RECLUTA", coins: 0, points: Number(row.points || 0), team: row.team_name || "", teamLogo: "",
    publicName: row.public_name || "", published: row.published === true, opinion: "",
    lists: { games: [], recent: [], events: [], tournaments: [], activity: [] }
  };
  await inTransaction((client) => saveRecord(client, req.params.id, req.user.id, input));
  const result = await pool.query(`${RECORD_SELECT} WHERE u.id = $1`, [req.params.id]);
  res.json({ record: shapeRecord(result.rows[0]) });
}));

module.exports = router;
