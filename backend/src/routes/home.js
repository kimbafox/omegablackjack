const express = require("express");
const { pool } = require("../db");
const A = require("../auth");
const { httpError } = require("../uploads");

const router = express.Router();

router.get("/home-discord-stats", A.wrap(async (req, res) => {
  const guildId = process.env.DISCORD_GUILD_ID || process.env.GUILD_ID;
  if (!pool || !guildId) throw httpError(503, "Las estadísticas de Discord no están configuradas.");
  const [guild, games, players] = await Promise.all([
    pool.query("SELECT member_count, updated_at FROM omega_discord_guild_stats WHERE guild_id = $1", [guildId]),
    pool.query(`
      SELECT MIN(g.game_name) AS name, COUNT(*)::int AS players
        FROM omega_discord_weekly_games g
        JOIN omega_discord_tracking t ON t.consent_id = g.consent_id
        JOIN users u ON u.id::text = t.account_id AND u.discord_id::text = t.discord_id
       WHERE g.guild_id = $1 AND g.week_start = date_trunc('week', NOW() AT TIME ZONE 'America/La_Paz')::date
         AND u.is_active
       GROUP BY g.game_key ORDER BY players DESC, name ASC LIMIT 3`, [guildId]),
    pool.query(`
      SELECT u.id, u.nickname, u.discord_avatar_url, p.avatar_url, p.avatar_source, w.played_ms
        FROM omega_discord_weekly_players w
        JOIN omega_discord_tracking t ON t.consent_id = w.consent_id
        JOIN users u ON u.id::text = t.account_id AND u.discord_id::text = t.discord_id
        LEFT JOIN profiles p ON p.user_id = u.id
       WHERE w.guild_id = $1 AND w.week_start = date_trunc('week', NOW() AT TIME ZONE 'America/La_Paz')::date
         AND u.is_active
       ORDER BY w.played_ms DESC, LOWER(u.nickname), u.id LIMIT 3`, [guildId])
  ]);
  res.json({
    members: guild.rows[0] ? guild.rows[0].member_count : null,
    updatedAt: guild.rows[0] ? guild.rows[0].updated_at : null,
    games: games.rows,
    players: players.rows.map(row => ({ id: row.id, nickname: row.nickname, avatar: A.avatarFor(row), seconds: Math.floor(Number(row.played_ms) / 1000) }))
  });
}));

router.get("/home-highlights", A.wrap(async (req, res) => {
  if (!pool) throw httpError(503, "La base de datos no está configurada.");
  const [forum, shop, wiki, wikiSetting] = await Promise.all([
    pool.query(`
      SELECT p.id, p.title, p.body, p.created_at,
             (SELECT image_url FROM forum_post_images i WHERE i.post_id = p.id ORDER BY position LIMIT 1) AS cover
        FROM forum_posts p
       ORDER BY RANDOM()
       LIMIT 8`),
    pool.query(`
      SELECT id, slug, category, title, description, cover_url
        FROM shop_items
       WHERE visibility = 'publicado'
       ORDER BY RANDOM()
       LIMIT 8`),
    pool.query(`
      SELECT a.id, a.title, a.summary, a.cover, a.updated_at
        FROM (
          SELECT w.*, (SELECT m.media_url FROM wiki_article_media m
                        WHERE m.article_id = w.id ORDER BY m.position LIMIT 1) AS cover
            FROM wiki_articles w
           WHERE w.visibility = 'publico'
        ) a
       ORDER BY RANDOM()
       LIMIT 8`),
    pool.query("SELECT setting_value FROM site_settings WHERE setting_key = 'zx_visibility'")
  ]);
  const wikiPublic = !wikiSetting.rowCount || wikiSetting.rows[0].setting_value === "public";
  res.json({
    forum: forum.rows.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.body,
      cover: row.cover || "/assets/logo_oficial.png",
      url: "/foro/"
    })),
    shop: shop.rows.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      cover: row.cover_url || "/assets/anxpoworld.png",
      url: `/anxpoworld/publicacion/${row.slug}`
    })),
    wiki: wikiPublic ? wiki.rows.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.summary,
      cover: row.cover || "/assets/registroszzx.png",
      url: `/registrozx/articulo?id=${encodeURIComponent(row.id)}`
    })) : []
  });
}));

module.exports = router;
