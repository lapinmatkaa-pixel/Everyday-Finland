const indexCache = { data: null, promise: null };
const letterCache = new Map();

export async function loadSearchIndex() {
  if (indexCache.data) return indexCache.data;
  if (!indexCache.promise) {
    indexCache.promise = fetch('./data/search_index.json')
      .then((res) => {
        if (!res.ok) throw new Error('search_index.json yüklenemedi');
        return res.json();
      })
      .then((data) => {
        indexCache.data = data;
        return data;
      });
  }
  return indexCache.promise;
}

export async function searchDictionary(query, limit = 30) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const index = await loadSearchIndex();
  const startsWith = [];
  const contains = [];

  for (const item of index) {
    const h = item.h.toLowerCase();
    const en = (item.en || '').toLowerCase();
    if (h.startsWith(q)) {
      startsWith.push(item);
    } else if (h.includes(q) || en.includes(q)) {
      contains.push(item);
    }
    if (startsWith.length >= limit) break;
  }
  return [...startsWith, ...contains].slice(0, limit);
}

export async function getEntry(id, letter) {
  const key = letter.toLowerCase();
  if (!letterCache.has(key)) {
    const url = `./data/${encodeURIComponent(key)}.json`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${key}.json yüklenemedi`);
    const list = await res.json();
    const map = new Map(list.map((entry) => [entry.id, entry]));
    letterCache.set(key, map);
  }
  return letterCache.get(key).get(id) || null;
}
