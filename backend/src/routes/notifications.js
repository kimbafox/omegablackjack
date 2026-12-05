const express = require("express");
const { pool } = require("../db");
const A = require("../auth");

const router = express.Router();
const WEEK = "INTERVAL '7 days'";

// Las notificaciones duran 7 días; se limpian al consultar y cada hora.
const purge = () => pool.query(`DELETE FROM user_notifications WHERE created_at < NOW() - ${WEEK}`).catch(() => {});
setInterval(purge, 60 * 60 * 1000).unref();

router.use("/notifications", A.requireAuth, A.rateLimit({ windowMs: 60 * 1000, max: 60, key: "notif" }));

router.get("/notifications", A.wrap(async (req, res) => {
  await purge();
  const own = (await pool.query(
    `SELECT id, kind, title, body, link, read_at, created_at FROM user_notifications
      WHERE user_id = $1 AND created_at >= NOW() - ${WEEK} ORDER BY created_at DESC LIMIT 30`,
    [req.user.id]
  )).rows;
  const forum = (await pool.query(
    `SELECT p.id, p.title, p.created_at, u.nickname FROM forum_posts p JOIN users u ON u.id = p.user_id
      WHERE u.role = 'administrador' AND p.created_at >= NOW() - ${WEEK} ORDER BY p.created_at DESC LIMIT 1`
  )).rows[0];
  const items = own.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, link: n.link, read: Boolean(n.read_at), date: n.created_at }));
  if (forum) {
    items.push({
      id: "forum:" + forum.id, kind: "foro", title: "Nuevo en el foro",
      body: `${forum.nickname} publicó: ${String(forum.title).slice(0, 120)}`, link: "/foro/", read: false, date: forum.created_at
    });
    items.sort((a, b) => new Date(b.date) - new Date(a.date));
  }
  res.json({ items });
}));

router.post("/notifications/read", A.wrap(async (req, res) => {
  await pool.query("UPDATE user_notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL", [req.user.id]);
  res.json({ ok: true });
}));

module.exports = router;
