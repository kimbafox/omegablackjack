const fs = require("fs");
const path = require("path");

const frontend = path.join(__dirname, "..", "frontend");
const assets = path.join(frontend, "assets");

function optimizedImages(req, res, next) {
  if (!["GET", "HEAD"].includes(req.method) || !req.path.startsWith("/assets/") || !/\.(png|jpe?g)$/i.test(req.path)) {
    return next();
  }
  res.vary("Accept");
  if (!/\bimage\/webp\b/i.test(req.get("accept") || "") || !req.accepts("image/webp")) return next();

  let decoded;
  try { decoded = decodeURIComponent(req.path); } catch (_) { return next(); }
  const candidate = path.resolve(frontend, `.${decoded}.webp`);
  const relative = path.relative(assets, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !fs.existsSync(candidate)) return next();
  const query = req.url.indexOf("?");
  req.url = query === -1
    ? `${req.url}.webp`
    : `${req.url.slice(0, query)}.webp${req.url.slice(query)}`;
  next();
}

module.exports = optimizedImages;
