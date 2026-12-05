const { removeStored, httpError } = require("./uploads");
const { recordFailure } = require("./monitor");

async function deletePost(pool, id, { ownerId, adminId } = {}) {
  const client = await pool.connect();
  let keys;
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT id FROM forum_posts WHERE id = $1 AND ($2::uuid IS NULL OR user_id = $2) FOR UPDATE",
      [id, ownerId || null]
    );
    if (!found.rowCount) throw httpError(404, "Publicación no encontrada.");
    keys = (await client.query("SELECT storage_key FROM forum_post_images WHERE post_id = $1", [id])).rows.map((row) => row.storage_key);
    await client.query("DELETE FROM forum_posts WHERE id = $1", [id]);
    if (adminId) {
      await client.query(
        "INSERT INTO audit_logs (actor_id, action, entity, entity_id) VALUES ($1, 'moderation.delete', 'forum_posts', $2)",
        [adminId, id]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  let warning;
  for (const key of keys) {
    try {
      await removeStored(key, { throwOnError: true });
    } catch (error) {
      warning = "La publicación se eliminó, pero no se pudieron borrar todas sus imágenes del almacenamiento.";
      recordFailure(500, "No se pudo borrar una imagen del almacenamiento.");
    }
  }
  return warning;
}

module.exports = { deletePost };
