function normalizeSearch(value) {
  return String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function similarPatterns(value) {
  const query = normalizeSearch(value);
  if (query.length < 4 || query.length > 50 || !/^[a-z0-9 _-]+$/.test(query)) return [];
  const escape = (text) => text.replace(/[\\%_]/g, "\\$&");
  const patterns = new Set();
  for (let i = 0; i < query.length; i++) {
    patterns.add(`%${escape(query.slice(0, i))}_${escape(query.slice(i + 1))}%`);
    patterns.add(`%${escape(query.slice(0, i))}${escape(query.slice(i + 1))}%`);
    patterns.add(`%${escape(query.slice(0, i + 1))}%${escape(query.slice(i + 1))}%`);
    if (i + 1 < query.length) {
      patterns.add(`%${escape(query.slice(0, i) + query[i + 1] + query[i] + query.slice(i + 2))}%`);
    }
  }
  return [...patterns];
}

module.exports = { normalizeSearch, similarPatterns };
