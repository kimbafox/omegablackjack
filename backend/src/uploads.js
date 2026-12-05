const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");
const sharp = require("sharp");

let cloudinary = null;
if (process.env.CLOUDINARY_URL) {
  cloudinary = require("cloudinary").v2;
  cloudinary.config({ secure: true });
} else {
  console.warn("[uploads] CLOUDINARY_URL no configurado: los archivos se guardarán en disco local (se pierden al redesplegar).");
}

const LOCAL_DIR = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, "..", "uploads");

const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"];
const MB = 1024 * 1024;

function makeUpload({ maxBytes }) {
  return multer({
    storage: multer.diskStorage({
      destination: os.tmpdir(),
      filename: (req, file, cb) => cb(null, `omg-${crypto.randomUUID()}`)
    }),
    limits: { fileSize: maxBytes, files: 12 }
  });
}

function readHead(file, length = 16) {
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, 0);
    return buffer;
  } finally {
    fs.closeSync(fd);
  }
}

// Valida el contenido real (no solo el tipo declarado por el navegador).
function sniffImage(file) {
  const h = readHead(file.path, 12);
  if (h.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return "jpg";
  if (h.slice(0, 4).toString() === "RIFF" && h.slice(8, 12).toString() === "WEBP") return "webp";
  if (h.slice(0, 6).toString() === "GIF87a" || h.slice(0, 6).toString() === "GIF89a") return "gif";
  return null;
}
const isPdf = (file) => readHead(file.path, 5).toString() === "%PDF-";

async function assertPdf(file, maxBytes = 5 * MB) {
  if (!file || file.size > maxBytes || !isPdf(file)) {
    throw httpError(400, `El archivo debe ser un PDF válido de máximo ${Math.round(maxBytes / MB)} MB.`);
  }
  const data = new Uint8Array(await fs.promises.readFile(file.path));
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data, isEvalSupported: false, useSystemFonts: true });
  try {
    const document = await task.promise;
    if (!document.numPages) throw httpError(400, "El PDF no contiene páginas.");
    await document.getPage(1);
  } catch (error) {
    if (error.name === "InvalidPDFException" || error.name === "PasswordException") {
      throw httpError(400, "El PDF está dañado o protegido con contraseña.");
    }
    throw error;
  } finally {
    await task.destroy();
  }
}

function assertImage(file, maxBytes = 5 * MB, { allowGif = false, maxGifBytes = maxBytes } = {}) {
  if (!file) throw httpError(400, "Falta la imagen.");
  const kind = sniffImage(file);
  if (!kind || (kind === "gif" && !allowGif)) {
    throw httpError(400, allowGif ? "Solo se permiten imágenes PNG, JPG, WEBP o GIF." : "Solo se permiten imágenes PNG, JPG o WEBP.");
  }
  const limit = kind === "gif" ? maxGifBytes : maxBytes;
  if (file.size > limit) throw httpError(400, `La imagen no debe superar ${Math.round(limit / MB)} MB.`);
  return kind;
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function cleanup(files) {
  for (const f of [].concat(files || [])) {
    if (f && f.path) fs.unlink(f.path, () => {});
  }
}

// Sube un archivo temporal a Cloudinary (o al disco local si no está configurado).
// Devuelve { url, key } donde key permite borrar el archivo después.
// local: true fuerza el disco (los archivos grandes superan los límites de Cloudinary).
async function storeFile(file, { folder, kind = "image", ext = "", local = false, allowLocalFallback = true, maxImageBytes = null }) {
  let source = file;
  let optimizedPath;
  try {
    if (kind === "image") {
      optimizedPath = path.join(os.tmpdir(), `omg-${crypto.randomUUID()}.webp`);
      let data;
      try {
        const input = ext === "gif" ? await fs.promises.readFile(file.path) : file.path;
        const attempts = maxImageBytes
          ? [[2560, 82], [1600, 70], [960, 60], [640, 50], [320, 40]]
          : [[2560, 82]];
        for (const [dimension, quality] of attempts) {
          data = await sharp(input, { animated: true, limitInputPixels: 40 * 1000 * 1000 })
            .rotate()
            .resize({ width: dimension, height: dimension, fit: "inside", withoutEnlargement: true })
            .webp({ quality })
            .toBuffer();
          if (!maxImageBytes || data.length <= maxImageBytes) break;
        }
      } catch (error) {
        console.warn("[uploads] imagen inválida:", error.message);
        throw httpError(400, "La imagen está dañada o es demasiado grande para procesarla.");
      }
      if (maxImageBytes && data.length > maxImageBytes) {
        throw httpError(400, `No se pudo comprimir el GIF a ${Math.round(maxImageBytes / MB)} MB sin eliminar su animación.`);
      }
      await fs.promises.writeFile(optimizedPath, data);
      source = { ...file, path: optimizedPath, size: data.length };
      ext = "webp";
    }
    if (cloudinary && !local) {
      const resourceType = kind === "image" ? "image" : "raw";
      const options = { folder: `omeganetics/${folder}`, resource_type: resourceType, use_filename: false, unique_filename: true };
      if (resourceType === "raw" && ext) options.public_id = `${crypto.randomUUID()}.${ext}`;
      try {
        const result = source.size > 18 * MB
          ? await new Promise((resolve, reject) => cloudinary.uploader.upload_large(source.path, { ...options, chunk_size: 6 * MB }, (e, r) => (e ? reject(e) : resolve(r))))
          : await cloudinary.uploader.upload(source.path, options);
        return { url: result.secure_url, key: { id: result.public_id, type: resourceType } };
      } catch (error) {
        if (!allowLocalFallback || !/too large/i.test(String(error && error.message))) throw error;
      }
    }
    await fs.promises.mkdir(path.join(LOCAL_DIR, folder), { recursive: true });
    const name = `${crypto.randomUUID()}${ext ? "." + ext : ""}`;
    const target = path.join(LOCAL_DIR, folder, name);
    try {
      await fs.promises.rename(source.path, target);
    } catch (error) {
      if (error.code !== "EXDEV") throw error;
      await fs.promises.copyFile(source.path, target);
    }
    return { url: `/uploads/${folder}/${name}`, key: { local: `${folder}/${name}` } };
  } finally {
    if (optimizedPath) {
      await fs.promises.unlink(optimizedPath).catch((error) => {
        if (error.code !== "ENOENT") console.warn("[uploads] no se pudo borrar el archivo temporal:", error.message);
      });
    }
  }
}

async function removeStored(key, { throwOnError = false } = {}) {
  try {
    if (!key) return;
    if (key.local) {
      const target = path.resolve(LOCAL_DIR, key.local);
      if (!target.startsWith(path.resolve(LOCAL_DIR) + path.sep)) throw new Error("Ruta de archivo no válida.");
      try {
        await fs.promises.unlink(target);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    } else if (key.id) {
      if (!cloudinary) throw new Error("Cloudinary no está configurado.");
      const result = await cloudinary.uploader.destroy(key.id, { resource_type: key.type || "image" });
      if (!["ok", "not found"].includes(result.result)) throw new Error("Cloudinary no confirmó la eliminación.");
    } else {
      throw new Error("Identificador de archivo no válido.");
    }
  } catch (error) {
    console.warn("[uploads] no se pudo borrar el archivo:", error.message);
    if (throwOnError) throw error;
  }
}

function signedManualDownload(manualUrl, keys) {
  if (!cloudinary || !Array.isArray(keys)) return null;
  const url = new URL(manualUrl);
  if (url.hostname !== "res.cloudinary.com" || url.pathname.split("/")[1] !== cloudinary.config().cloud_name) return null;
  const match = url.pathname.match(/^\/[^/]+\/raw\/upload\/(?:v\d+\/)?(omeganetics\/anxpo\/manuals\/[a-zA-Z0-9._-]+\.pdf)$/);
  if (!match || !keys.some((key) => key && key.type === "raw" && key.id === match[1])) return null;
  return cloudinary.utils.private_download_url(match[1], "", {
    resource_type: "raw", type: "upload", attachment: false,
    expires_at: Math.floor(Date.now() / 1000) + 60
  });
}

module.exports = {
  makeUpload, assertImage, isPdf, assertPdf, cleanup, storeFile, removeStored, httpError, LOCAL_DIR, IMAGE_MIMES, MB,
  signedManualDownload, usingCloudinary: Boolean(cloudinary)
};
