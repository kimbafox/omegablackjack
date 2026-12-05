const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const RAW_KEY = String(process.env.ROULETTE_CODE_KEY || "");

// Clave de cifrado: ROULETTE_CODE_KEY; si falta, una derivada de JWT_SECRET (persiste entre despliegues);
// y como último recurso una clave aleatoria en .secrets/ (fuera de git).
function loadKey() {
  if (RAW_KEY.length >= 24) return crypto.createHash("sha256").update(RAW_KEY).digest();
  const file = path.join(__dirname, "..", ".secrets", "roulette.key");
  try {
    if (fs.existsSync(file)) return Buffer.from(fs.readFileSync(file, "utf8").trim(), "hex");
    const jwt = String(process.env.JWT_SECRET || "");
    if (jwt.length >= 24) return Buffer.from(crypto.hkdfSync("sha256", jwt, "omega-salt-v1", "roulette-codes", 32));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const key = crypto.randomBytes(32);
    fs.writeFileSync(file, key.toString("hex"), { mode: 0o600 });
    console.warn("[seguridad] Clave de cifrado creada en .secrets/roulette.key. Respáldala o define ROULETTE_CODE_KEY (24+ caracteres).");
    return key;
  } catch (error) {
    console.error("[seguridad] No se pudo preparar la clave de cifrado:", error.message);
    return null;
  }
}
const KEY = loadKey();
const HAS_KEY = Boolean(KEY && KEY.length === 32);

function canStoreSecrets() {
  return HAS_KEY;
}

// Cifra un código con AES-256-GCM; sin clave (solo desarrollo) se guarda con prefijo "p1:".
function seal(plain) {
  if (!HAS_KEY) return "p1:" + plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return "e1:" + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64url");
}

function open(stored) {
  if (typeof stored !== "string") return "";
  if (stored.startsWith("p1:")) return stored.slice(3);
  if (!stored.startsWith("e1:")) return stored; // filas antiguas sin cifrar
  if (!HAS_KEY) return "";
  try {
    const buf = Buffer.from(stored.slice(3), "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", KEY, buf.subarray(0, 12));
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
  } catch (_) {
    return "";
  }
}

function fingerprint(slug, code) {
  return crypto.createHmac("sha256", KEY || "omega-dev").update(`${slug}:${code}`).digest("hex");
}

// Hash lento con sal y "pimienta" del servidor para PIN y respuesta secreta.
function hashSecret(value) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(value + RAW_KEY, salt, 32, { N: 16384, r: 8, p: 1 });
  return salt.toString("hex") + ":" + hash.toString("hex");
}

function verifySecret(value, stored) {
  const [saltHex, hashHex] = String(stored || "").split(":");
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(value + RAW_KEY, Buffer.from(saltHex, "hex"), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(actual, expected);
}

const normalizeAnswer = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

module.exports = { canStoreSecrets, seal, open, fingerprint, hashSecret, verifySecret, normalizeAnswer };
