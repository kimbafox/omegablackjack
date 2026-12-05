const fs = require("fs");
const path = require("path");

const ASSETS = path.join(__dirname, "..", "frontend", "assets");

function listImages(folder) {
  try {
    return fs.readdirSync(path.join(ASSETS, folder))
      .filter((f) => /^[\w.-]+\.(png|jpe?g|webp)$/i.test(f) && !/\.(png|jpe?g)\.webp$/i.test(f))
      .sort();
  } catch (_) {
    return [];
  }
}

const avatarFiles = () => listImages("perfiles")
  .filter((file) => /^perfil(?:[1-9]|10)\.png$/i.test(file))
  .sort((a, b) => a.localeCompare(b, "es", { numeric: true }));
const coverFiles = () => listImages("fondo");
const avatarUrl = (file) => `/assets/perfiles/${file}`;
const coverUrl = (file) => `/assets/fondo/${file}`;

module.exports = { avatarFiles, coverFiles, avatarUrl, coverUrl };
