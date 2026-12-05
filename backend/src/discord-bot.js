"use strict";
// Conecta el módulo omeganetics-discord: rutas web y bot en segundo plano.
const path = require("path");
const { spawn } = require("child_process");
const { pathToFileURL } = require("url");

const DIR = path.join(__dirname, "..", "omeganetics-discord");
let child = null;
let stopping = false;

async function mountDiscordPlaytime(app, pool, requireAuth, port) {
  const { createDiscordPlaytimeRouter } = await import(pathToFileURL(path.join(DIR, "src", "routes.mjs")).href);
  const webOrigin = process.env.OMEGA_WEB_ORIGIN || process.env.PUBLIC_URL || `http://localhost:${port}`;
  app.use(createDiscordPlaytimeRouter({
    pool,
    requireAuth,
    getAccountId: (req) => req.user && req.user.id,
    webOrigin
  }));
}

function startDiscordBot(pool) {
  const token = process.env.DISCORD_BOT_TOKEN || process.env.DISCORD_TOKEN;
  const guildId = process.env.DISCORD_GUILD_ID || process.env.GUILD_ID;
  const databaseUrl = process.env.DATABASE_URL || (pool && pool.options && pool.options.connectionString);
  if (!token || !guildId) {
    console.warn("[discord] Bot no iniciado: faltan DISCORD_TOKEN y GUILD_ID (o DISCORD_BOT_TOKEN y DISCORD_GUILD_ID).");
    return;
  }
  if (!databaseUrl) {
    console.warn("[discord] Bot no iniciado: falta la base de datos.");
    return;
  }
  let restarts = 0;
  const launch = () => {
    console.log("[discord] Lanzando proceso del bot…");
    child = spawn(process.execPath, [path.join(DIR, "src", "bot.mjs")], {
      env: { ...process.env, DISCORD_BOT_TOKEN: token, DISCORD_GUILD_ID: guildId, DATABASE_URL: databaseUrl },
      stdio: "inherit"
    });
    child.on("exit", (code) => {
      child = null;
      if (stopping || code === 0) return;
      if (++restarts > 5) return console.error("[discord] El bot falló demasiadas veces; no se reinicia más.");
      console.error(`[discord] El bot terminó (código ${code}). Reintentando en 15 s…`);
      setTimeout(() => { if (!stopping) launch(); }, 15000).unref();
    });
  };
  launch();
  const stop = () => { stopping = true; if (child) child.kill("SIGTERM"); };
  process.once("exit", stop);
  process.once("SIGTERM", () => { stop(); process.exit(0); });
  process.once("SIGINT", () => { stop(); process.exit(0); });
}

module.exports = { mountDiscordPlaytime, startDiscordBot };
