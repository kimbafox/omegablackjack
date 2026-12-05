const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { pool } = require("./db");

const COOKIE = "omg_session";
const SESSION_DAYS = 7;
const IS_PROD = process.env.NODE_ENV === "production";

let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  JWT_SECRET = crypto.randomBytes(32).toString("hex");
  console.warn("[auth] JWT_SECRET no configurado: las sesiones se invalidarán al reiniciar.");
}

const ADMIN_EMAILS = new Set(
  [process.env.ADMIN_EMAIL, ...(process.env.ADMIN_EMAILS || "").split(",")]
    .map((e) => String(e || "").trim().toLowerCase())
    .filter(Boolean)
);
const isAdminEmail = (email) => ADMIN_EMAILS.has(String(email || "").toLowerCase());

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v) => typeof v === "string" && UUID_RE.test(v);

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    try { out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim()); } catch (_) { /* cookie corrupta */ }
  }
  return out;
}

function cookieOptions(maxAgeSeconds) {
  return { httpOnly: true, secure: IS_PROD, sameSite: "lax", path: "/", maxAge: maxAgeSeconds * 1000 };
}

function startSession(res, userId, sessionVersion) {
  const token = jwt.sign({ sub: userId, sv: sessionVersion }, JWT_SECRET, { expiresIn: `${SESSION_DAYS}d` });
  res.cookie(COOKIE, token, cookieOptions(SESSION_DAYS * 86400));
}

function endSession(res) {
  res.clearCookie(COOKIE, { path: "/" });
}

// Firma datos de corta vida (estado OAuth) para no depender de memoria del servidor.
function signShort(payload, seconds = 600) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: seconds });
}
function verifyShort(token) {
  try { return jwt.verify(token, JWT_SECRET); } catch (_) { return null; }
}

const DEFAULT_AVATAR = "/assets/logo_oficial.png";

function avatarFor(row) {
  if (row.avatar_source === "discord" && row.discord_avatar_url) return row.discord_avatar_url;
  return row.avatar_url || DEFAULT_AVATAR;
}

const USER_SELECT = `
  SELECT u.id, u.user_number, u.email, u.nickname, u.role, u.email_verified, u.session_version, u.google_sub IS NOT NULL AS has_google,
         u.password_hash IS NOT NULL AS has_password,
         u.discord_id, u.discord_username, u.discord_avatar_url, u.discord_linked_at,
         p.first_name, p.last_name, p.description, p.avatar_url, p.avatar_source, p.cover_url, p.country, p.discord_public,
         r.name AS rank_name
    FROM users u
    LEFT JOIN profiles p ON p.user_id = u.id
    LEFT JOIN ranks r ON r.id = p.rank_id`;

async function loadUserById(id) {
  if (!pool || !isUuid(id)) return null;
  const result = await pool.query(`${USER_SELECT} WHERE u.id = $1 AND u.is_active`, [id]);
  return result.rows[0] || null;
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    nickname: row.nickname,
    firstName: row.first_name || "",
    lastName: row.last_name || "",
    description: row.description || "",
    rank: row.rank_name || "RECLUTA",
    country: row.country || "",
    role: row.role,
    isAdmin: row.role === "administrador",
    emailVerified: row.email_verified,
    avatarSource: row.avatar_source || "omega",
    avatar: avatarFor(row),
    ownAvatar: row.avatar_url || DEFAULT_AVATAR,
    cover: row.cover_url || "/assets/fondo/wall3.png",
    discord: {
      linked: Boolean(row.discord_id),
      username: row.discord_username || "",
      avatar: row.discord_avatar_url || "",
      public: Boolean(row.discord_public)
    }
  };
}

// Mantiene el rol de administrador sincronizado con ADMIN_EMAILS (solo con correo verificado).
async function syncAdminRole(row) {
  const shouldBeAdmin = isAdminEmail(row.email) && row.email_verified === true;
  const target = shouldBeAdmin ? "administrador" : "usuario";
  if (row.role !== target) {
    await pool.query("UPDATE users SET role = $2 WHERE id = $1", [row.id, target]);
    row.role = target;
  }
  return row;
}

async function attachUser(req, res, next) {
  req.user = null;
  const token = parseCookies(req)[COOKIE];
  if (!token || !pool) return next();
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch (_) {
    return next();
  }
  try {
    const row = await loadUserById(payload.sub);
    if (row && (payload.sv === undefined ? 0 : payload.sv) === row.session_version) req.user = await syncAdminRole(row);
    next();
  } catch (error) {
    next(error);
  }
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Debes iniciar sesión.", code: "auth_required" });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Debes iniciar sesión.", code: "auth_required" });
  if (req.user.role !== "administrador") return res.status(403).json({ error: "Acceso solo para administradores.", code: "admin_required" });
  next();
}

// Rechaza peticiones que modifican datos desde otro origen.
function sameOriginOnly(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.get("sec-fetch-site") === "cross-site") {
    return res.status(403).json({ error: "Origen no permitido." });
  }
  const origin = req.headers.origin;
  if (origin) {
    let parsed;
    try { parsed = new URL(origin); } catch (_) {
      return res.status(403).json({ error: "Origen no permitido." });
    }
    if (parsed.host !== req.get("host") || parsed.protocol !== `${req.protocol}:`) {
      return res.status(403).json({ error: "Origen no permitido." });
    }
  }
  next();
}

function rateLimit({ windowMs, max, key = "global" }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, windowMs).unref();
  return (req, res, next) => {
    const id = `${key}:${req.ip}`;
    const now = Date.now();
    const entry = hits.get(id) && hits.get(id).reset > now ? hits.get(id) : { count: 0, reset: now + windowMs };
    entry.count += 1;
    hits.set(id, entry);
    if (entry.count > max) {
      res.set("Retry-After", String(Math.ceil((entry.reset - now) / 1000)));
      return res.status(429).json({ error: "Demasiados intentos. Espera unos minutos e inténtalo de nuevo." });
    }
    next();
  };
}

function safeNextPath(value, fallback = "/perfil.html") {
  const v = String(value || "");
  return /^\/[A-Za-z0-9_\-./?=&%#]*$/.test(v) && !v.startsWith("//") ? v : fallback;
}

module.exports = {
  COOKIE, isAdminEmail, isUuid, wrap, parseCookies, cookieOptions, startSession, endSession,
  signShort, verifyShort, avatarFor, publicUser, loadUserById, USER_SELECT, syncAdminRole,
  attachUser, requireAuth, requireAdmin, sameOriginOnly, rateLimit, safeNextPath,
  DEFAULT_AVATAR, IS_PROD
};
