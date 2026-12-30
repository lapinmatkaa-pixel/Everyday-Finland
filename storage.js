// localStorage tabanlı kalıcılık, örnek veri, JSON içe/dışa aktarma.
import { createSRS, normalizeSRS, DAY_MS } from './srs.js';

export const STORAGE_KEY = 'lumo.cards.v1';
export const SCHEMA_VERSION = 1;
export const EXPORT_FORMAT = 'lumo-decks';
export const LIMITS = { deckName: 60, deckDesc: 180, front: 300, back: 500, hint: 300 };
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_DECKS = 200;
const MAX_IMPORT_CARDS = 10000;

export const DECK_COLORS = [
  { id: 'coral', value: '#d95d43' },
  { id: 'sea', value: '#2c8577' },
  { id: 'sun', value: '#d99a36' },
  { id: 'sky', value: '#4f78a8' },
  { id: 'plum', value: '#8e5a8a' },
  { id: 'moss', value: '#74853b' },
];
const COLOR_IDS = new Set(DECK_COLORS.map((c) => c.id));

export function colorValue(colorId) {
  return (DECK_COLORS.find((c) => c.id === colorId) || DECK_COLORS[0]).value;
}

export function uid(prefix = 'id') {
  let random;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    random = crypto.randomUUID();
  } else {
    random = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
  return `${prefix}_${random}`;
}

export class ImportError extends Error {
  constructor(code) {
    super(code);
    this.name = 'ImportError';
    this.code = code;
  }
}

const str = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const isoOr = (value, fallback) => {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallback;
};

export const BULK_MAX_CARDS = 1000;
const SAMPLE_DECK_NAME = 'Günlük Fince (Arkipäivän suomea)';

/**
 * Toplu kart metnini ayrıştırır: her satır “Fince ifade ; Türkçe karşılık ; ipucu (isteğe bağlı)”.
 * Boş satırlar yok sayılır; ön/arka yüzü eksik satırlar atlanır ve sayılır.
 */
export function parseCardLines(text) {
  const result = { cards: [], skipped: 0, total: 0 };
  if (typeof text !== 'string') return result;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    result.total += 1;
    if (result.cards.length >= BULK_MAX_CARDS) {
      result.skipped += 1;
      continue;
    }
    const parts = line.split(/[;；]/);
    const front = str(parts[0], LIMITS.front);
    const back = str(parts[1], LIMITS.back);
    const hint = str(parts.slice(2).map((s) => s.trim()).filter(Boolean).join(' ; '), LIMITS.hint);
    if (!front || !back) {
      result.skipped += 1;
      continue;
    }
    result.cards.push({ front, back, hint });
  }
  return result;
}

/** Fince → Türkçe örnek deste: 5 kart hemen, 3 kart ileri tarihte. */
function buildSampleDeck(now) {
  const deckId = uid('deck');
  const stamp = new Date(now).toISOString();
  const deck = {
    id: deckId,
    name: SAMPLE_DECK_NAME,
    description: 'Günlük hayatta sık geçen Fince kelimeler; örnek cümleler ve Türkçe karşılıklarıyla.',
    color: 'sea',
    createdAt: stamp,
    updatedAt: stamp,
  };

  // [ön yüz (Fince), arka yüz (Türkçe), ipucu: Fince örnek cümle — Türkçe bağlam/çeviri]
  const samples = [
    ['hyvä', 'iyi, güzel', 'Hyvää huomenta! Se oli oikein hyvä idea. — Günaydın! Bu gerçekten iyi bir fikirdi.'],
    ['kiitos', 'teşekkürler, sağ ol', 'Kiitos avusta! – Ole hyvä. — Yardımın için teşekkürler! – Rica ederim.'],
    ['sisu', 'azim, sebat, dayanıklılık', 'Suomalaisella sisulla jaksaa vaikka läpi lumen. — Fin azmiyle kardan bile geçilir.'],
    ['mukava', 'hoş, keyifli, rahat', 'Täällä on mukava istua ja jutella. — Burada oturup sohbet etmek keyifli.'],
    ['onnistua', 'başarmak, başarılı olmak', 'Koe onnistui hyvin! — Sınav iyi geçti, başarılı oldu!'],
    ['arki', 'günlük hayat, sıradan gün', 'Arki alkaa taas maanantaina. — Günlük hayat pazartesi yeniden başlar.'],
    ['jaksaa', 'gücü yetmek, dayanmak', 'En jaksa nousta aikaisin. — Sabah erken kalkmaya gücüm yetmiyor.'],
    ['ilmoittautua', 'kayıt olmak, kaydolmak', 'Ilmoittaudu kurssille verkossa. — Kursa çevrimiçi kaydol.'],
  ];

  // İlk 5 kart yeni ve hemen tekrar bekliyor; son 3 kart ileri tarihli, tutarlı bir SRS geçmişine sahip.
  const seedMeta = [
    { intervalDays: 0, lastRating: null, ease: 2.5, reps: 0 },
    { intervalDays: 0, lastRating: null, ease: 2.5, reps: 0 },
    { intervalDays: 0, lastRating: null, ease: 2.5, reps: 0 },
    { intervalDays: 0, lastRating: null, ease: 2.5, reps: 0 },
    { intervalDays: 0, lastRating: null, ease: 2.5, reps: 0 },
    { intervalDays: 1, lastRating: 'good', ease: 2.5, reps: 1 },
    { intervalDays: 2, lastRating: 'hard', ease: 2.35, reps: 2 },
    { intervalDays: 5, lastRating: 'good', ease: 2.35, reps: 3 },
  ];
  const cards = samples.map(([front, back, hint], i) => {
    const meta = seedMeta[i];
    const srs = {
      ...createSRS(now),
      due: new Date(now + meta.intervalDays * DAY_MS).toISOString(),
      intervalDays: meta.intervalDays,
      ease: meta.ease,
      reps: meta.reps,
      lastRating: meta.lastRating,
      lastReviewedAt: meta.intervalDays > 0 ? stamp : null,
    };
    return {
      id: uid('card'),
      deckId,
      front,
      back,
      hint,
      createdAt: stamp,
      updatedAt: stamp,
      srs,
    };
  });

  return { deck, cards };
}

/** İlk açılışta yüklenen örnek deste. */
export function createInitialState({ now = Date.now(), theme = 'light', language = 'tr' } = {}) {
  const { deck, cards } = buildSampleDeck(now);
  return {
    version: SCHEMA_VERSION,
    settings: { language, theme, sampleSeeded: true },
    decks: [deck],
    cards,
  };
}

/**
 * Örnek deste kayıtlıysa ama kartları boş/bozuk kaldıysa (eski şema ya da eksik kartlar)
 * 8 Fince → Türkçe örnek kartı yeniden yükler. Daha önce onarılmış kayıtlara dokunmaz.
 */
function repairSampleDeck(state, now) {
  const existing = state.decks.find((d) => d.name === SAMPLE_DECK_NAME);
  const onlySampleDeck = state.decks.length === 1 && existing;

  // Kök neden onarımı: örnek deste duruyor ama kayıtlı kart dizisi boşsa (0/0 görünümü)
  // örnek kartları aynı deste kimliğiyle yeniden yükle.
  if (onlySampleDeck && state.cards.length === 0) {
    const { cards: reseedCards } = buildSampleDeck(now);
    state.cards = reseedCards.map((c) => ({ ...c, deckId: existing.id }));
    state.settings.sampleSeeded = true;
    return state;
  }

  if (state.settings.sampleSeeded) return state;
  if (existing && state.cards.some((c) => c.deckId === existing.id)) {
    state.settings.sampleSeeded = true;
    return state;
  }
  const { deck: sampleDeck, cards: sampleCards } = buildSampleDeck(now);
  if (existing) {
    state.cards = [
      ...state.cards,
      ...sampleCards.map((c) => ({ ...c, deckId: existing.id })),
    ];
  } else if (state.decks.length === 0 && state.cards.length === 0) {
    state.decks = [sampleDeck];
    state.cards = sampleCards;
  }
  state.settings.sampleSeeded = true;
  return state;
}

// Eski sürümün İngilizce örnek destesi: dokunulmamışsa yeni Fince örnek desteyle değiştirilir.
const LEGACY_SEED_NAME = 'Günlük İngilizce';
const LEGACY_SEED_FRONTS = new Set([
  'serendipity',
  'resilient',
  'to unwind',
  'curious',
  'bittersweet',
  'to figure out',
  'glimpse',
  'overwhelmed',
]);

function migrateLegacySeed(state, now) {
  const legacy = state.decks.find(
    (d) => d.name === LEGACY_SEED_NAME && state.cards.some((c) => c.deckId === d.id),
  );
  if (!legacy) return state;
  const legacyCards = state.cards.filter((c) => c.deckId === legacy.id);
  // Kullanıcı bu desteye kendi kartlarını eklediyse verisini korumak için dokunma.
  if (!legacyCards.every((c) => LEGACY_SEED_FRONTS.has(c.front))) return state;

  const { deck, cards } = buildSampleDeck(now);
  state.decks = [deck, ...state.decks.filter((d) => d.id !== legacy.id)];
  state.cards = [...cards, ...state.cards.filter((c) => c.deckId !== legacy.id)];
  return state;
}

/** Kayıtlı durumu okur; eksik veya bozuksa örnek veriyle başlar. */
export function loadState({ now = Date.now(), theme = 'light', language = 'tr' } = {}) {
  let parsed;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (raw) parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.decks) || !Array.isArray(parsed.cards)) {
    return createInitialState({ now, theme, language });
  }

  const settings = parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {};
  const state = {
    version: SCHEMA_VERSION,
    settings: {
      language: ['tr', 'fi', 'en'].includes(settings.language) ? settings.language : language,
      theme: settings.theme === 'dark' || settings.theme === 'light' ? settings.theme : theme,
      sampleSeeded: settings.sampleSeeded === true,
    },
    decks: [],
    cards: [],
  };

  const deckIds = new Set();
  for (const rawDeck of parsed.decks) {
    if (!rawDeck || typeof rawDeck !== 'object') continue;
    const name = str(rawDeck.name, LIMITS.deckName);
    if (!name) continue;
    let id = typeof rawDeck.id === 'string' && rawDeck.id ? rawDeck.id : uid('deck');
    if (deckIds.has(id)) id = uid('deck');
    deckIds.add(id);
    state.decks.push({
      id,
      name,
      description: str(rawDeck.description, LIMITS.deckDesc),
      color: COLOR_IDS.has(rawDeck.color) ? rawDeck.color : 'coral',
      createdAt: isoOr(rawDeck.createdAt, new Date(now).toISOString()),
      updatedAt: isoOr(rawDeck.updatedAt, new Date(now).toISOString()),
    });
  }

  const cardIds = new Set();
  for (const rawCard of parsed.cards) {
    if (!rawCard || typeof rawCard !== 'object') continue;
    const front = str(rawCard.front, LIMITS.front);
    const back = str(rawCard.back, LIMITS.back);
    if (!front || !back) continue;
    // Eski şemada deckId eksikse tek deste varsa karta onu bağla; yoksa kartı atla.
    let cardDeckId = rawCard.deckId;
    if (!deckIds.has(cardDeckId)) {
      if (state.decks.length === 1) cardDeckId = state.decks[0].id;
      else continue;
    }
    let id = typeof rawCard.id === 'string' && rawCard.id ? rawCard.id : uid('card');
    if (cardIds.has(id)) id = uid('card');
    cardIds.add(id);
    state.cards.push({
      id,
      deckId: cardDeckId,
      front,
      back,
      hint: str(rawCard.hint, LIMITS.hint),
      createdAt: isoOr(rawCard.createdAt, new Date(now).toISOString()),
      updatedAt: isoOr(rawCard.updatedAt, new Date(now).toISOString()),
      srs: normalizeSRS(rawCard.srs, now),
    });
  }

  migrateLegacySeed(state, now);
  return repairSampleDeck(state, now);
}

/** Durumu localStorage'a yazar. Depolama kullanılamıyorsa false döner (uygulama bellekte çalışmaya devam eder). */
export function saveState(state) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: SCHEMA_VERSION,
        settings: state.settings,
        decks: state.decks,
        cards: state.cards,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/** Bir desteyi ya da tüm desteleri sürüm damgalı JSON metnine çevirir. */
export function exportData(state, deckId = null) {
  const decks = deckId ? state.decks.filter((d) => d.id === deckId) : state.decks;
  const ids = new Set(decks.map((d) => d.id));
  const cards = state.cards.filter((c) => ids.has(c.deckId));
  return JSON.stringify(
    {
      format: EXPORT_FORMAT,
      version: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      decks,
      cards,
    },
    null,
    2,
  );
}

function extractPayload(data) {
  if (Array.isArray(data)) {
    // Yalnızca destelerden oluşan basit bir dizi de kabul edilir.
    return { decks: data, cards: [] };
  }
  if (!data || typeof data !== 'object') return null;
  if (Array.isArray(data.decks)) {
    return { decks: data.decks, cards: Array.isArray(data.cards) ? data.cards : [] };
  }
  if (data.deck && typeof data.deck === 'object') {
    return { decks: [data.deck], cards: Array.isArray(data.cards) ? data.cards : [] };
  }
  if (typeof data.name === 'string' && Array.isArray(data.cards)) {
    return { decks: [data], cards: data.cards };
  }
  return null;
}

/**
 * JSON metnini mevcut durumla birleştirir. Mevcut desteler korunur; çakışan kimlikler yenilenir.
 * Geçersiz dosyada ImportError fırlatır.
 */
export function importDecks(text, existing, now = Date.now()) {
  if (typeof text !== 'string' || text.length > MAX_IMPORT_BYTES) throw new ImportError('invalid_file');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ImportError('invalid_json');
  }
  if (data && typeof data === 'object' && !Array.isArray(data) && data.format && data.format !== EXPORT_FORMAT) {
    throw new ImportError('unknown_format');
  }
  const payload = extractPayload(data);
  if (!payload || payload.decks.length === 0) throw new ImportError('no_decks');
  if (payload.decks.length > MAX_IMPORT_DECKS || payload.cards.length > MAX_IMPORT_CARDS) throw new ImportError('too_large');

  const takenDeckIds = new Set(existing.decks.map((d) => d.id));
  const takenCardIds = new Set(existing.cards.map((c) => c.id));
  const stamp = new Date(now).toISOString();
  const addedDecks = [];
  const idMap = new Map();

  for (const rawDeck of payload.decks) {
    if (!rawDeck || typeof rawDeck !== 'object') continue;
    const name = str(rawDeck.name, LIMITS.deckName);
    if (!name) continue;
    const originalId = typeof rawDeck.id === 'string' && rawDeck.id ? rawDeck.id : null;
    let id = originalId;
    if (!id || takenDeckIds.has(id)) id = uid('deck');
    takenDeckIds.add(id);
    if (originalId) idMap.set(originalId, id);
    addedDecks.push({
      id,
      name,
      description: str(rawDeck.description, LIMITS.deckDesc),
      color: COLOR_IDS.has(rawDeck.color) ? rawDeck.color : 'coral',
      createdAt: isoOr(rawDeck.createdAt, stamp),
      updatedAt: isoOr(rawDeck.updatedAt, stamp),
    });
  }
  if (addedDecks.length === 0) throw new ImportError('no_decks');

  const onlyDeck = addedDecks.length === 1 ? addedDecks[0] : null;
  const addedCards = [];
  for (const rawCard of payload.cards) {
    if (!rawCard || typeof rawCard !== 'object') continue;
    const front = str(rawCard.front, LIMITS.front);
    const back = str(rawCard.back, LIMITS.back);
    if (!front || !back) continue;
    const mappedDeck = rawCard.deckId ? idMap.get(rawCard.deckId) : onlyDeck?.id;
    if (!mappedDeck) continue;
    let id = typeof rawCard.id === 'string' && rawCard.id ? rawCard.id : uid('card');
    if (takenCardIds.has(id)) id = uid('card');
    takenCardIds.add(id);
    addedCards.push({
      id,
      deckId: mappedDeck,
      front,
      back,
      hint: str(rawCard.hint, LIMITS.hint),
      createdAt: isoOr(rawCard.createdAt, stamp),
      updatedAt: isoOr(rawCard.updatedAt, stamp),
      srs: rawCard.srs ? normalizeSRS(rawCard.srs, now) : createSRS(now),
    });
  }

  return {
    decks: [...existing.decks, ...addedDecks],
    cards: [...existing.cards, ...addedCards],
    deckCount: addedDecks.length,
    cardCount: addedCards.length,
  };
}
