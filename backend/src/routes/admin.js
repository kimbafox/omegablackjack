const express = require("express");
const { pool } = require("../db");
const A = require("../auth");
const mail = require("../mail");
const { recentFailures } = require("../monitor");
const { httpError, usingCloudinary } = require("../uploads");
const { deletePost } = require("../forum-posts");
const { normalizeSearch, similarPatterns } = require("../search");

const router = express.Router();
router.use("/admin", A.requireAdmin);

router.get("/admin/status", A.wrap(async (req, res) => {
  let database = "ok";
  try {
    await pool.query("SELECT 1");
  } catch (error) {
    database = "error";
    console.error("[admin] No se pudo comprobar PostgreSQL:", error.message);
  }
  res.json({
    database,
    mail: mail.configured() ? "configured" : "not_configured",
    storage: usingCloudinary ? "cloudinary" : "local",
    events: recentFailures()
  });
}));

router.get("/admin/moderation", A.wrap(async (req, res) => {
  const search = String(req.query.q || "").trim().slice(0, 100);
  const numericSearch = /^#?\d+$/.test(search) ? BigInt(search.replace(/^#/, "")) : null;
  const userNumber = numericSearch !== null && numericSearch <= 9223372036854775807n ? numericSearch.toString() : null;
  const state = req.query.state || "all";
  if (!["all", "active", "suspended"].includes(state)) throw httpError(400, "Estado de usuario no válido.");
  const normalized = normalizeSearch(search);
  const [users, posts, comments] = await Promise.all([
    pool.query(`SELECT u.id, u.user_number, u.nickname, u.email, u.role, u.is_active,
      u.discord_avatar_url, p.avatar_url, p.avatar_source, p.first_name, p.last_name FROM users u
      LEFT JOIN profiles p ON p.user_id = u.id
      WHERE ($4 = 'all' OR u.is_active = ($4 = 'active'))
        AND (position($3 in lower(u.nickname)) > 0 OR position(lower($1) in lower(u.email)) > 0
          OR position($3 in translate(lower(concat_ws(' ', p.first_name, p.last_name)), 'áéíóúüñ', 'aeiouun')) > 0
          OR u.user_number = $2::bigint OR lower(u.nickname) LIKE ANY($5::text[])
          OR translate(lower(concat_ws(' ', p.first_name, p.last_name)), 'áéíóúüñ', 'aeiouun') LIKE ANY($5::text[]))
      ORDER BY CASE WHEN $1 = '' THEN RANDOM() ELSE 0 END,
               CASE WHEN u.user_number = $2::bigint OR lower(u.nickname) = $3 THEN 0
                    WHEN position($3 in lower(u.nickname)) > 0 THEN 1 ELSE 2 END, u.registered_at DESC
      LIMIT CASE WHEN $1 = '' THEN 20 ELSE 100 END`,
      [search, userNumber, normalized, state, similarPatterns(search)]),
    pool.query(`SELECT p.id, p.title, u.nickname FROM forum_posts p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC LIMIT 100`),
    pool.query(`SELECT c.id, c.body, u.nickname FROM forum_comments c JOIN users u ON u.id = c.user_id ORDER BY c.created_at DESC LIMIT 100`)
  ]);
  res.json({ users: users.rows.map(({ avatar_url, avatar_source, discord_avatar_url, ...user }) => ({
    ...user, avatar: A.avatarFor({ avatar_url, avatar_source, discord_avatar_url })
  })), posts: posts.rows, comments: comments.rows });
}));

router.put("/admin/users/:id/active", A.wrap(async (req, res) => {
  if (!A.isUuid(req.params.id)) throw httpError(404, "Usuario no encontrado.");
  if (typeof req.body.active !== "boolean") throw httpError(400, "Estado no válido.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query("SELECT id, email, role, email_verified, is_active FROM users WHERE id = $1 FOR UPDATE", [req.params.id]);
    if (!found.rowCount) throw httpError(404, "Usuario no encontrado.");
    const target = found.rows[0];
    if (target.id === req.user.id || target.role === "administrador" || (target.email_verified && A.isAdminEmail(target.email))) {
      throw httpError(403, "No puedes modificar la cuenta de un administrador.");
    }
    if (target.is_active !== req.body.active) {
      await client.query("UPDATE users SET is_active = $2, session_version = session_version + 1 WHERE id = $1", [target.id, req.body.active]);
      await client.query(
        "INSERT INTO audit_logs (actor_id, action, entity, entity_id) VALUES ($1, $2, 'users', $3)",
        [req.user.id, req.body.active ? "moderation.user.activate" : "moderation.user.suspend", target.id]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  res.json({ ok: true });
}));

router.delete("/admin/forum/:kind/:id", A.wrap(async (req, res) => {
  const { kind, id } = req.params;
  if (!["posts", "comments"].includes(kind) || !A.isUuid(id)) throw httpError(404, "Contenido no encontrado.");
  if (kind === "posts") {
    const warning = await deletePost(pool, id, { adminId: req.user.id });
    return res.json({ ok: true, ...(warning ? { warning } : {}) });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const deleted = await client.query("DELETE FROM forum_comments WHERE id = $1 RETURNING id", [id]);
    if (!deleted.rowCount) throw httpError(404, "Contenido no encontrado.");
    await client.query(
      "INSERT INTO audit_logs (actor_id, action, entity, entity_id) VALUES ($1, $2, $3, $4)",
      [req.user.id, "moderation.delete", "forum_comments", id]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  res.json({ ok: true });
}));

module.exports = router;
