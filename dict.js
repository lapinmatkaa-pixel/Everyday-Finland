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

export function normalizeText(str) {
  return String(str ?? '')
    .toLowerCase()
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/å/g, 'a');
}

export async function searchDictionary(query, limit = 30) {
  const raw = String(query ?? '').trim().toLowerCase();
  const q = normalizeText(raw);
  if (!q && !raw) return [];
  const index = await loadSearchIndex();
  const startsWith = [];
  const contains = [];
  const english = [];
  const seen = new Set();

  const add = (list, item) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    list.push(item);
  };

  for (const item of index) {
    const h = String(item.h || '').toLowerCase();
    const nh = normalizeText(h);
    const en = String(item.en || '').toLowerCase();
    const nen = normalizeText(en);
    if (h.startsWith(raw) || (q && nh.startsWith(q))) {
      add(startsWith, item);
    } else if (h.includes(raw) || (q && nh.includes(q))) {
      add(contains, item);
    } else if (en.includes(raw) || (q && nen.includes(q))) {
      add(english, item);
    }
  }

  // Gövde toleransı: sorgu 4+ karakter ise ve sonuç azsa son 1-2 karakteri esnet.
  const total = startsWith.length + contains.length + english.length;
  if (q.length >= 4 && total < limit) {
    const stems = [q.slice(0, -1), q.slice(0, -2)].filter((s) => s.length >= 3);
    if (stems.length) {
      for (const item of index) {
        if (seen.size >= limit * 2) break;
        if (seen.has(item.id)) continue;
        const nh = normalizeText(item.h || '');
        if (stems.some((s) => nh.includes(s))) add(contains, item);
      }
    }
  }

  return [...startsWith, ...contains, ...english].slice(0, limit);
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
