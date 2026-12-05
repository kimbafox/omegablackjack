const express = require("express");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const { pool } = require("../db");
const A = require("../auth");
const { makeUpload, assertImage, cleanup, storeFile, httpError } = require("../uploads");
const { avatarFiles, avatarUrl } = require("../assets");
const mail = require("../mail");
const { sendToken } = require("../account-tokens");
const { recordFailure } = require("../monitor");

const router = express.Router();
const uploadAvatar = makeUpload({ maxBytes: 5 * 1024 * 1024 });
const authLimiter = A.rateLimit({ windowMs: 15 * 60 * 1000, max: 20, key: "auth" });

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const NICKNAME_RE = /^[A-Za-z0-9_]{3,24}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Hash falso para igualar el tiempo de respuesta cuando el correo no existe.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(8).toString("hex"), 10);

const clean = (v, max) => String(v == null ? "" : v).trim().slice(0, max);

function needDb(req, res, next) {
  if (!pool) return res.status(503).json({ error: "La base de datos no está configurada en el servidor." });
  next();
}

router.get("/auth/config", (req, res) => {
  res.json({
    googleClientId: GOOGLE_CLIENT_ID,
    discordEnabled: Boolean(process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET),
    avatars: avatarFiles()
  });
});

router.get("/me", (req, res) => {
  if (!req.user) return res.status(401).json({ error: "No hay sesión.", code: "auth_required" });
  res.json({ user: A.publicUser(req.user) });
});

async function uniqueNickname(client, base) {
  let seed = String(base || "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 18);
  if (seed.length < 3) seed = `omega${seed}`;
  for (let i = 0; i < 12; i++) {
    const candidate = i === 0 ? seed : `${seed}${Math.floor(1000 + Math.random() * 9000)}`;
    const exists = await client.query("SELECT 1 FROM users WHERE LOWER(nickname) = LOWER($1)", [candidate]);
    if (!exists.rowCount) return candidate;
  }
  return `omega${crypto.randomBytes(4).toString("hex")}`.slice(0, 24);
}

async function createAccount(client, { email, nickname, passwordHash, googleSub, emailVerified, firstName, lastName, avatarSource, avatarPath }) {
  const user = await client.query(
    `INSERT INTO users (email, nickname, password_hash, google_sub, email_verified, last_login_at)
     VALUES ($1, $2, $3, $4, $5, NOW()) RETURNING id`,
    [email, nickname, passwordHash, googleSub, emailVerified]
  );
  const id = user.rows[0].id;
  await client.query(
    `INSERT INTO profiles (user_id, rank_id, first_name, last_name, avatar_url, avatar_source)
     VALUES ($1, (SELECT id FROM ranks WHERE slug = 'recluta'), $2, $3, $4, $5)`,
    [id, firstName, lastName, avatarPath || null, avatarSource || "omega"]
  );
  await client.query("INSERT INTO omega_wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [id]);
  return id;
}

router.post("/auth/register", authLimiter, needDb, uploadAvatar.single("avatarFile"), A.wrap(async (req, res) => {
  const file = req.file;
  try {
    const firstName = clean(req.body.nombre, 80);
    const lastName = clean(req.body.apellidos, 100);
    const nickname = clean(req.body.nickname, 24);
    const email = clean(req.body.email, 254).toLowerCase();
    const password = String(req.body.password || "");
    const choice = clean(req.body.avatar, 60);

    if (!firstName || !lastName) throw httpError(400, "Indica tu nombre y apellidos.");
    if (!NICKNAME_RE.test(nickname)) throw httpError(400, "El nickname debe tener entre 3 y 24 caracteres: letras, números o guion bajo.");
    if (!EMAIL_RE.test(email)) throw httpError(400, "El correo electrónico no es válido.");
    if (password.length < 8 || Buffer.byteLength(password) > 72) throw httpError(400, "La contraseña debe tener entre 8 y 72 caracteres.");
    if (A.isAdminEmail(email)) throw httpError(403, "Este correo es de administrador. Entra con «Continuar con Google».");

    let avatarSource = "omega";
    let avatarPath = null;
    let customKind = null;
    if (choice === "custom") {
      customKind = assertImage(file);
      avatarSource = "custom";
    } else if (choice) {
      if (!avatarFiles().includes(choice)) throw httpError(400, "El avatar seleccionado no existe.");
      avatarPath = avatarUrl(choice);
    } else {
      throw httpError(400, "Selecciona un avatar o sube una fotografía.");
    }

    const passwordHash = await bcrypt.hash(password, 11);
    const client = await pool.connect();
    let userId;
    try {
      await client.query("BEGIN");
      userId = await createAccount(client, { email, nickname, passwordHash, googleSub: null, emailVerified: false, firstName, lastName, avatarSource: avatarSource === "custom" ? "omega" : avatarSource, avatarPath });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (error.code === "23505") {
        const field = /nickname/.test(error.constraint || "") ? "nickname" : "correo";
        throw httpError(409, field === "nickname" ? "Ese nickname ya está en uso." : "Ya existe una cuenta con ese correo.");
      }
      throw error;
    } finally {
      client.release();
    }

    let warning = null;
    if (customKind) {
      try {
        const stored = await storeFile(file, { folder: "avatars", ext: customKind });
        await pool.query("UPDATE profiles SET avatar_url = $2, avatar_source = 'custom', updated_at = NOW() WHERE user_id = $1", [userId, stored.url]);
      } catch (error) {
        console.error("[auth] no se pudo guardar la foto de perfil:", error.message);
        warning = "Tu cuenta se creó, pero no se pudo guardar la foto. Puedes subirla desde tu perfil.";
      }
    }

    const row = await A.loadUserById(userId);
    A.startSession(res, userId, row.session_version);
    if (mail.configured()) {
      try {
        await sendToken(row, "verify");
      } catch (error) {
        console.error("[cuenta] No se pudo enviar la verificación:", error.message);
        recordFailure(503, "No se pudo enviar un correo de verificación.");
        warning = [warning, "No se pudo enviar el correo de verificación; inténtalo desde tu perfil."].filter(Boolean).join(" ");
      }
    } else {
      warning = [warning, "El correo de verificación aún no está configurado."].filter(Boolean).join(" ");
    }
    const user = A.publicUser(row);
    res.status(201).json({ user, warning });
  } finally {
    cleanup(file);
  }
}));

router.post("/auth/login", authLimiter, needDb, A.wrap(async (req, res) => {
  const email = clean(req.body.email, 254).toLowerCase();
  const password = String(req.body.password || "");
  const found = await pool.query("SELECT id, password_hash FROM users WHERE LOWER(email) = $1 AND is_active", [email]);
  const row = found.rows[0];
  const ok = await bcrypt.compare(password, (row && row.password_hash) || DUMMY_HASH);
  if (!row || !row.password_hash || !ok) {
    if (row && !row.password_hash) return res.status(401).json({ error: "Esta cuenta usa Google. Pulsa «Continuar con Google»." });
    return res.status(401).json({ error: "Correo o contraseña incorrectos." });
  }
  await pool.query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [row.id]);
  const user = await A.loadUserById(row.id);
  A.startSession(res, row.id, user.session_version);
  res.json({ user: A.publicUser(user) });
}));

async function verifyGoogleCredential(credential) {
  if (!GOOGLE_CLIENT_ID) throw httpError(503, "El acceso con Google no está configurado.");
  const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
  if (!response.ok) throw httpError(401, "No se pudo validar tu cuenta de Google.");
  const info = await response.json();
  const issuerOk = info.iss === "accounts.google.com" || info.iss === "https://accounts.google.com";
  if (info.aud !== GOOGLE_CLIENT_ID || !issuerOk || String(info.email_verified) !== "true" || !info.email || !info.sub) {
    throw httpError(401, "La cuenta de Google no es válida o su correo no está verificado.");
  }
  return info;
}

router.post("/auth/google", authLimiter, needDb, A.wrap(async (req, res) => {
  const credential = String(req.body.credential || "");
  if (!credential || credential.length > 4000) throw httpError(400, "Falta la credencial de Google.");
  const info = await verifyGoogleCredential(credential);
  const email = String(info.email).toLowerCase();

  const client = await pool.connect();
  let userId;
  try {
    await client.query("BEGIN");
    const bySub = await client.query("SELECT id FROM users WHERE google_sub = $1 AND is_active", [info.sub]);
    if (bySub.rowCount) {
      userId = bySub.rows[0].id;
    } else {
      const byEmail = await client.query("SELECT id FROM users WHERE LOWER(email) = $1 AND is_active FOR UPDATE", [email]);
      if (byEmail.rowCount) {
        userId = byEmail.rows[0].id;
        // Google verificó el correo: se enlaza y se descarta una contraseña que pudo crear alguien sin verificar ese correo.
        await client.query(
          `UPDATE users SET google_sub = $2, email_verified = TRUE,
                  password_hash = CASE WHEN email_verified THEN password_hash ELSE NULL END,
                  session_version = session_version + CASE WHEN email_verified THEN 0 ELSE 1 END
            WHERE id = $1`,
          [userId, info.sub]
        );
      } else {
        const nickname = await uniqueNickname(client, info.given_name || email.split("@")[0]);
        const firstName = clean(info.given_name || email.split("@")[0], 80) || "Jugador";
        const lastName = clean(info.family_name, 100) || "-";
        userId = await createAccount(client, { email, nickname, passwordHash: null, googleSub: info.sub, emailVerified: true, firstName, lastName, avatarSource: "omega", avatarPath: avatarFiles()[0] ? avatarUrl(avatarFiles()[0]) : null });
      }
    }
    await client.query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [userId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  const user = await A.loadUserById(userId);
  A.startSession(res, userId, user.session_version);
  res.json({ user: A.publicUser(user) });
}));

router.post("/auth/logout", (req, res) => {
  A.endSession(res);
  res.json({ ok: true });
});

module.exports = router;
