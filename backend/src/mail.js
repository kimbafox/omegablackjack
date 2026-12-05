const nodemailer = require("nodemailer");

function configured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_PORT && process.env.SMTP_USER &&
    process.env.SMTP_PASSWORD && process.env.SMTP_FROM && process.env.PUBLIC_URL);
}

async function sendAccountEmail({ to, token, purpose }) {
  if (!configured()) {
    const error = new Error("El correo no está configurado.");
    error.status = 503;
    throw error;
  }
  const base = new URL(process.env.PUBLIC_URL);
  if (base.protocol !== "https:" && !(base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname))) {
    throw new Error("PUBLIC_URL debe usar HTTPS.");
  }
  const url = new URL("/cuenta.html", base);
  url.hash = `${purpose}=${encodeURIComponent(token)}`;
  const verify = purpose === "verify";
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT),
    secure: process.env.SMTP_SECURE === "true",
    requireTLS: process.env.NODE_ENV === "production" && process.env.SMTP_SECURE !== "true",
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });
  try {
    await transport.sendMail({
      from: process.env.SMTP_FROM,
      to,
      subject: verify ? "Verifica tu correo de OMEGANETICS" : "Recupera tu contraseña de OMEGANETICS",
      text: `${verify ? "Verifica tu correo" : "Restablece tu contraseña"} con este enlace:\n\n${url.href}\n\nEl enlace caduca en una hora. Si no solicitaste esta acción, ignora este mensaje.`
    });
  } finally {
    transport.close();
  }
}

module.exports = { configured, sendAccountEmail };
