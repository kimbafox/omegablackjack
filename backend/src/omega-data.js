const { avatarFor } = require("./auth");

const RECORD_SELECT = `
  SELECT u.id, u.nickname, u.discord_avatar_url,
         p.description, p.avatar_url, p.avatar_source, r.name AS rank_name,
         w.balance, rs.points, t.name AS team_name, t.logo_url AS team_logo,
         ar.body AS opinion, orr.public_name, orr.data, COALESCE(orr.published, FALSE) AS published
    FROM users u
    LEFT JOIN profiles p ON p.user_id = u.id
    LEFT JOIN ranks r ON r.id = p.rank_id
    LEFT JOIN omega_wallets w ON w.user_id = u.id
    LEFT JOIN ranking_scores rs ON rs.user_id = u.id
    LEFT JOIN omega_team_members tm ON tm.user_id = u.id
    LEFT JOIN teams t ON t.id = tm.team_id
    LEFT JOIN admin_reviews ar ON ar.user_id = u.id
    LEFT JOIN omega_records orr ON orr.user_id = u.id`;

const list = (value) => (Array.isArray(value) ? value : []);
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

function shapeRecord(row) {
  const data = row.data || {};
  const games = list(data.games);
  return {
    uid: row.id,
    nickname: row.nickname,
    name: row.public_name || "",
    rank: row.rank_name || "RECLUTA",
    bio: row.description || "",
    avatar: avatarFor(row),
    team: row.team_name || "",
    teamLogo: row.team_logo || "",
    points: num(row.points),
    coins: num(row.balance),
    hours: games.reduce((sum, g) => sum + num(g.hours), 0),
    games,
    recent: list(data.recent),
    events: list(data.events),
    tournaments: list(data.tournaments),
    activity: list(data.activity),
    opinion: row.opinion || "",
    published: row.published === true
  };
}

function summarizeGames(rows) {
  const games = new Map();
  const activity = [];
  for (const row of rows) {
    const data = row.data || {};
    const seen = new Set();
    for (const game of list(data.games)) {
      if (!game || typeof game.name !== "string") continue;
      const name = game.name.trim().slice(0, 100);
      if (!name) continue;
      const key = name.toLocaleLowerCase("es");
      if (!games.has(key)) games.set(key, { name, hours: 0, players: 0 });
      const entry = games.get(key);
      entry.hours += num(game.hours);
      if (!seen.has(key)) { entry.players++; seen.add(key); }
    }
    for (const item of list(data.recent)) {
      if (!item || typeof item.name !== "string" || typeof item.date !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || !item.name.trim()) continue;
      activity.push({ uid: row.id, nickname: row.nickname, text: item.name.trim().slice(0, 100), kind: "game", date: item.date });
    }
    for (const item of list(data.activity)) {
      if (!item || typeof item.text !== "string" || typeof item.date !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || !item.text.trim()) continue;
      activity.push({ uid: row.id, nickname: row.nickname, text: item.text.trim().slice(0, 200), kind: "activity", date: item.date });
    }
  }
  return {
    games: [...games.values()].sort((a, b) => b.hours - a.hours || b.players - a.players || a.name.localeCompare(b.name, "es")).slice(0, 20),
    activity: activity.sort((a, b) => b.date.localeCompare(a.date) || a.nickname.localeCompare(b.nickname, "es")).slice(0, 20)
  };
}

module.exports = { RECORD_SELECT, shapeRecord, summarizeGames };
