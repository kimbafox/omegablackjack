const express = require("express");
const { pool } = require("../db");
const A = require("../auth");
const { makeUpload, assertImage, cleanup, storeFile, removeStored, httpError, MB } = require("../uploads");
const { deletePost } = require("../forum-posts");

const router = express.Router();
const upload = makeUpload({ maxBytes: 5 * MB });
const text = (value, max) => String(value == null ? "" : value).trim().slice(0, max);
const categories = new Set(["anuncios", "eventos", "comunidad", "social", "ayuda", "recomendaciones"]);
const postLimit = A.rateLimit({ windowMs: 60 * 60 * 1000, max: 10, key: "forum-post" });
const commentLimit = A.rateLimit({ windowMs: 10 * 60 * 1000, max: 40, key: "forum-comment" });
const requireDatabase = () => {
  if (!pool) throw httpError(503, "La base de datos no está configurada.");
};

function shapePost(row) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    category: row.category,
    createdAt: row.created_at,
    editedAt: row.edited_at,
    author: { id: row.user_id, nickname: row.nickname, avatar: A.avatarFor(row), role: row.role, isModerator: row.role === "administrador" },
    images: [],
    comments: []
  };
}

router.get("/forum/posts", A.wrap(async (req, res) => {
  requireDatabase();
  const category = req.query.category;
  if (category !== undefined && (typeof category !== "string" || !categories.has(category))) {
    throw httpError(400, "Categoría no válida.");
  }
  const result = await pool.query(`
    SELECT p.id, p.user_id, p.title, p.body, p.category, p.created_at, p.edited_at, u.nickname, u.role,
           pr.avatar_url, pr.avatar_source, u.discord_avatar_url
      FROM forum_posts p
      JOIN users u ON u.id = p.user_id
      LEFT JOIN profiles pr ON pr.user_id = u.id
     WHERE ($1::text IS NULL OR p.category = $1)
     ORDER BY p.created_at DESC
     LIMIT 100`, [category || null]);
  const posts = result.rows.map(shapePost);
  const byId = new Map(posts.map((post) => [post.id, post]));
  const ids = posts.map((post) => post.id);
  if (ids.length) {
    const [images, comments] = await Promise.all([
      pool.query("SELECT post_id, image_url FROM forum_post_images WHERE post_id = ANY($1::uuid[]) ORDER BY position", [ids]),
      pool.query(`
        SELECT c.id, c.post_id, c.user_id, c.body, c.created_at, u.nickname,
               p.avatar_url, p.avatar_source, u.discord_avatar_url
          FROM forum_comments c
          JOIN users u ON u.id = c.user_id
          LEFT JOIN profiles p ON p.user_id = u.id
         WHERE c.post_id = ANY($1::uuid[])
         ORDER BY c.created_at`, [ids])
    ]);
    for (const image of images.rows) byId.get(image.post_id).images.push(image.image_url);
    for (const comment of comments.rows) {
      byId.get(comment.post_id).comments.push({
        id: comment.id,
        body: comment.body,
        createdAt: comment.created_at,
        author: { id: comment.user_id, nickname: comment.nickname, avatar: A.avatarFor(comment) }
      });
    }
  }
  res.json({ posts });
}));

router.get("/forum/users/:id", A.wrap(async (req, res) => {
  requireDatabase();
  if (!A.isUuid(req.params.id)) throw httpError(404, "Perfil no encontrado.");
  const result = await pool.query(`
    SELECT u.nickname, u.discord_avatar_url, p.avatar_url, p.avatar_source,
          r.name AS rank_name, COALESCE(o.published, FALSE) AS published,
          CASE WHEN p.discord_public AND u.discord_id IS NOT NULL THEN u.discord_username END AS public_discord_username,
          CASE WHEN p.discord_public AND u.discord_id IS NOT NULL THEN u.discord_avatar_url END AS public_discord_avatar
      FROM users u LEFT JOIN profiles p ON p.user_id = u.id
      LEFT JOIN omega_records o ON o.user_id = u.id
      LEFT JOIN ranks r ON r.id = p.rank_id
     WHERE u.id = $1 AND (u.is_active OR $2::boolean)`, [req.params.id, req.user?.role === "administrador"]);
  if (!result.rowCount) throw httpError(404, "Perfil no encontrado.");
  const row = result.rows[0];
  res.json({ profile: {
    nickname: row.nickname, avatar: A.avatarFor(row), rank: row.rank_name || "RECLUTA",
    hasPublicRecord: row.published,
    discord: row.public_discord_username ? { username: row.public_discord_username, avatar: row.public_discord_avatar } : null
  } });
}));

router.post("/forum/posts", A.requireAuth, postLimit, upload.array("images", 5), A.wrap(async (req, res) => {
  requireDatabase();
  const files = req.files || [];
  const stored = [];
  try {
    const title = text(req.body.title, 140);
    const body = text(req.body.body, 5000);
    const category = req.body.category === undefined ? "comunidad" : req.body.category;
    if (!title || !body) throw httpError(400, "El título y el texto son obligatorios.");
    if (typeof category !== "string" || !categories.has(category)) throw httpError(400, "Categoría no válida.");
    if (files.length > 5) throw httpError(400, "Puedes adjuntar hasta 5 imágenes.");
    const kinds = files.map((file) => assertImage(file));
    for (let index = 0; index < files.length; index++) {
      stored.push(await storeFile(files[index], { folder: "forum/images", ext: kinds[index] }));
    }
    const client = await pool.connect();
    let postId;
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "INSERT INTO forum_posts (user_id, title, body, category) VALUES ($1, $2, $3, $4) RETURNING id",
        [req.user.id, title, body, category]
      );
      postId = result.rows[0].id;
      for (let index = 0; index < stored.length; index++) {
        await client.query(
          "INSERT INTO forum_post_images (post_id, image_url, storage_key, position) VALUES ($1, $2, $3, $4)",
          [postId, stored[index].url, JSON.stringify(stored[index].key), index + 1]
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    res.status(201).json({ id: postId });
  } catch (error) {
    for (const file of stored) await removeStored(file.key);
    throw error;
  } finally {
    cleanup(files);
  }
}));

router.put("/forum/posts/:id", A.requireAuth, A.wrap(async (req, res) => {
  requireDatabase();
  if (!A.isUuid(req.params.id)) throw httpError(404, "Publicación no encontrada.");
  const input = req.body || {};
  if (typeof input.title !== "string" || typeof input.body !== "string" || typeof input.category !== "string") {
    throw httpError(400, "Indica un título, un mensaje y una categoría válidos.");
  }
  const title = text(input.title, 140);
  const body = text(input.body, 5000);
  if (!title || !body) throw httpError(400, "El título y el texto son obligatorios.");
  if (!categories.has(input.category)) throw httpError(400, "Categoría no válida.");
  const result = await pool.query(`
    UPDATE forum_posts
       SET edited_at = CASE WHEN (title, body, category) IS DISTINCT FROM ($3, $4, $5) THEN NOW() ELSE edited_at END,
           title = $3, body = $4, category = $5
     WHERE id = $1 AND user_id = $2
     RETURNING title, body, category, edited_at`, [req.params.id, req.user.id, title, body, input.category]);
  if (!result.rowCount) throw httpError(404, "Publicación no encontrada.");
  const row = result.rows[0];
  res.json({ post: { title: row.title, body: row.body, category: row.category, editedAt: row.edited_at } });
}));

router.delete("/forum/posts/:id", A.requireAuth, A.wrap(async (req, res) => {
  requireDatabase();
  if (!A.isUuid(req.params.id)) throw httpError(404, "Publicación no encontrada.");
  const warning = await deletePost(pool, req.params.id, { ownerId: req.user.id });
  res.json({ ok: true, ...(warning ? { warning } : {}) });
}));

router.post("/forum/posts/:id/comments", A.requireAuth, commentLimit, A.wrap(async (req, res) => {
  requireDatabase();
  if (!A.isUuid(req.params.id)) throw httpError(404, "Publicación no encontrada.");
  const body = text(req.body.body, 2000);
  if (!body) throw httpError(400, "Escribe un comentario.");
  const result = await pool.query(`
    WITH inserted AS (
      INSERT INTO forum_comments (post_id, user_id, body)
      SELECT $1, $2, $3 WHERE EXISTS (SELECT 1 FROM forum_posts WHERE id = $1)
      RETURNING id, created_at
    )
    SELECT * FROM inserted`, [req.params.id, req.user.id, body]);
  if (!result.rowCount) throw httpError(404, "Publicación no encontrada.");
  res.status(201).json({
    comment: {
      id: result.rows[0].id,
      body,
      createdAt: result.rows[0].created_at,
      author: { id: req.user.id, nickname: req.user.nickname, avatar: A.avatarFor(req.user) }
    }
  });
}));

module.exports = router;
