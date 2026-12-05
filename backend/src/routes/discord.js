const express = require("express");
const crypto = require("crypto");
const { pool } = require("../db");
const A = require("../auth");

const router = express.Router();
const API = "https://discord.com/api/v10";
const STATE_COOKIE = "omg_discord";

const clientId = () => process.env.DISCORD_CLIENT_ID || "";
const clientSecret = () => process.env.DISCORD_CLIENT_SECRET || "";
const configured = () => Boolean(clientId() && clientSecret());

function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol).split(",")[0].trim();
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}`;
}
const redirectUri = (req) => `${baseUrl(req)}/api/discord/callback`;

function discordAvatar(user) {
  if (user.avatar) {
    const ext = String(user.avatar).startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=256`;
  }
  const index = Number((BigInt(user.id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

function backTo(res, next, query) {
  const target = A.safeNextPath(next);
  const separator = target.includes("?") ? "&" : "?";
  res.redirect(`${target}${separator}${query}`);
}

// Paso 1: el usuario (con sesión) es enviado a Discord para autorizar la vinculación.
router.get("/discord/link", (req, res) => {
  if (!req.user) return res.redirect(`/login.html?next=${encodeURIComponent("/perfil.html")}`);
  const next = A.safeNextPath(req.query.next);
  if (!configured()) return backTo(res, next, "discord=error&reason=not_configured");

  const state = crypto.randomBytes(16).toString("hex");
  res.cookie(STATE_COOKIE, A.signShort({ state, uid: req.user.id, next }), A.cookieOptions(600));
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId(),
    scope: "identify",
    redirect_uri: redirectUri(req),
    state,
    prompt: "consent"
  });
  res.redirect(`https://discord.com/oauth2/authorize?${params}`);
});

// Paso 2: Discord devuelve el código; se confirma la identidad y se guarda el vínculo.
router.get("/discord/callback", A.wrap(async (req, res) => {
  const saved = A.verifyShort(A.parseCookies(req)[STATE_COOKIE]);
  res.clearCookie(STATE_COOKIE, { path: "/" });
  const next = (saved && saved.next) || "/perfil.html";

  if (!req.user || !saved || saved.uid !== req.user.id || !req.query.state || req.query.state !== saved.state) {
    return backTo(res, next, "discord=error&reason=state");
  }
  if (req.query.error || !req.query.code) return backTo(res, next, "discord=error&reason=denied");
  if (!configured() || !pool) return backTo(res, next, "discord=error&reason=not_configured");

  try {
    const tokenRes = await fetch(`${API}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId(),
        client_secret: clientSecret(),
        grant_type: "authorization_code",
        code: String(req.query.code),
        redirect_uri: redirectUri(req)
      })
    });
    if (!tokenRes.ok) {
      console.error("[discord] Intercambio OAuth rechazado, estado:", tokenRes.status);
      return backTo(res, next, "discord=error&reason=token");
    }
    const { access_token: accessToken } = await tokenRes.json();

    const meRes = await fetch(`${API}/users/@me`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!meRes.ok) {
      console.error("[discord] Consulta del perfil rechazada, estado:", meRes.status);
      return backTo(res, next, "discord=error&reason=profile");
    }
    const me = await meRes.json();
    if (!me.id || !/^\d{5,32}$/.test(String(me.id))) return backTo(res, next, "discord=error&reason=profile");

    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const current = await db.query("SELECT discord_id FROM users WHERE id = $1 FOR UPDATE", [req.user.id]);
      if (!current.rowCount) throw new Error("Usuario no encontrado al vincular Discord.");
      if (current.rows[0].discord_id !== String(me.id)) {
        await db.query("UPDATE profiles SET discord_public = FALSE WHERE user_id = $1", [req.user.id]);
      }
      await db.query(
        `UPDATE users SET discord_id = $2, discord_username = $3, discord_avatar_url = $4, discord_linked_at = NOW()
          WHERE id = $1`,
        [req.user.id, String(me.id), String(me.global_name || me.username || "").slice(0, 100), discordAvatar(me)]
      );
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      if (error.code === "23505") return backTo(res, next, "discord=error&reason=in_use");
      throw error;
    } finally {
      db.release();
    }
    return backTo(res, next, "discord=ok");
  } catch (error) {
    console.error("[discord] error al vincular:", error.message);
    return backTo(res, next, "discord=error&reason=server");
  }
}));

// Actualiza el avatar/nombre de Discord guardado (usa el token del bot; no se guardan tokens de usuario).
router.post("/discord/refresh", A.requireAuth, A.wrap(async (req, res) => {
  const token = process.env.DISCORD_TOKEN;
  if (!token) return res.json({ user: A.publicUser(req.user), refreshed: false });
  const response = await fetch(`${API}/users/${req.user.discord_id}`, { headers: { Authorization: `Bot ${token}` } });
  if (!response.ok) return res.json({ user: A.publicUser(req.user), refreshed: false });
  const me = await response.json();
  await pool.query(
    "UPDATE users SET discord_username = $2, discord_avatar_url = $3 WHERE id = $1",
    [req.user.id, String(me.global_name || me.username || "").slice(0, 100), discordAvatar(me)]
  );
  res.json({ user: A.publicUser(await A.loadUserById(req.user.id)), refreshed: true });
}));

module.exports = router;
