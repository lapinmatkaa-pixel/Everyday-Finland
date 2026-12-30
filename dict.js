const indexCache = { data: null, promise: null };
const letterCache = new Map();

// Arka planda sırayla ön yüklenecek harf dosyaları (kullanım sıklığına göre).
const PREFETCH_LETTERS = [
  'p', 'k', 's', 't', 'h', 'm', 'r', 'v', 'l', 'n', 'j', 'o',
  'a', 'i', 'e', 'u', 'y', 'ä', 'b', 'f', 'd', 'ö', 'g',
];
const PREFETCH_GAP_MS = 250;
let prefetchStarted = false;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scheduleIdle(task, timeout = 2000) {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(() => task(), { timeout });
  } else {
    setTimeout(task, 1500);
  }
}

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

async function prefetchLetter(letter) {
  const key = letter.toLowerCase();
  if (letterCache.has(key)) return;
  const url = `./data/${encodeURIComponent(key)}.json`;
  try {
    const res = await fetch(url, { priority: 'low' });
    if (!res.ok) return;
    const list = await res.json();
    if (!letterCache.has(key)) {
      letterCache.set(key, new Map(list.map((entry) => [entry.id, entry])));
    }
  } catch {
    // Ağ yoksa veya istek iptal edilirse sessizce devam et.
  }
}

export function prefetchDictionaryFiles() {
  if (prefetchStarted) return;
  prefetchStarted = true;
  scheduleIdle(async () => {
    try {
      await loadSearchIndex();
    } catch {
      // Dizin yüklenemezse harf dosyalarını yine de denemeye devam et.
    }
    for (const letter of PREFETCH_LETTERS) {
      await delay(PREFETCH_GAP_MS);
      await new Promise((resolve) => {
        scheduleIdle(async () => {
          await prefetchLetter(letter);
          resolve();
        });
      });
    }
  }, 1500);
}

if (typeof window !== 'undefined') {
  prefetchDictionaryFiles();
}
