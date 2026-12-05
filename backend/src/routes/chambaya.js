const express = require("express");
const { pool } = require("../db");
const A = require("../auth");
const { httpError } = require("../uploads");

const router = express.Router();

function requireDatabase() {
  if (!pool) throw httpError(503, "La base de datos no está configurada.");
}

router.get("/chambaya/release", A.wrap(async (req, res) => {
  requireDatabase();
  const result = await pool.query("SELECT version, url, size_bytes FROM chambaya_release WHERE id = 1");
  const row = result.rows[0];
  res.set("Cache-Control", "no-store");
  res.json({ release: row ? { version: row.version, url: row.url, sizeBytes: Number(row.size_bytes || 0) } : null });
}));

router.put("/chambaya/release", A.requireAdmin, A.wrap(async (req, res) => {
  requireDatabase();
  const version = typeof req.body.version === "string" ? req.body.version.trim() : "";
  let url;
  try {
    const parsed = new URL(String(req.body.url || ""));
    if (parsed.protocol !== "https:") throw new Error("protocol");
    url = parsed.href;
  } catch (_) {
    throw httpError(400, "Indica un enlace de descarga HTTPS válido.");
  }
  if (!version || version.length > 60) throw httpError(400, "Indica una versión de hasta 60 caracteres.");
  const result = await pool.query(
    `INSERT INTO chambaya_release (id, version, url, size_bytes, updated_at)
     VALUES (1, $1, $2, 0, now())
     ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, url = EXCLUDED.url,
       size_bytes = 0, updated_at = now()
     RETURNING version, url, size_bytes`,
    [version, url]
  );
  const row = result.rows[0];
  res.json({ release: { version: row.version, url: row.url, sizeBytes: Number(row.size_bytes || 0) } });
}));

module.exports = router;
