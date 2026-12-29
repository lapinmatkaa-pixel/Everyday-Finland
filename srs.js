// Aralıklı tekrar (SRS) çekirdeği — saf fonksiyonlar, DOM/ağ bağımlılığı yoktur.
export const MINUTE_MS = 60 * 1000;
export const DAY_MS = 24 * 60 * MINUTE_MS;
export const RATINGS = ['again', 'hard', 'good', 'easy'];
export const RATING_KEYS = { again: '1', hard: '2', good: '3', easy: '4' };

const MIN_EASE = 1.3;
const MAX_EASE = 3.2;
const MAX_INTERVAL_DAYS = 3650;

const round2 = (n) => Math.round(n * 100) / 100;
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const iso = (ms) => new Date(ms).toISOString();

/** Yeni bir kart için başlangıç zamanlama kaydı. */
export function createSRS(now = Date.now()) {
  return {
    due: iso(now),
    intervalDays: 0,
    ease: 2.5,
    reps: 0,
    lapses: 0,
    lastRating: null,
    lastReviewedAt: null,
  };
}

/** Dışarıdan gelen (localStorage / JSON) SRS verisini güvenli biçimde normalize eder. */
export function normalizeSRS(raw, now = Date.now()) {
  const base = createSRS(now);
  if (!raw || typeof raw !== 'object') return base;

  const dueMs = Date.parse(raw.due);
  const reviewedMs = Date.parse(raw.lastReviewedAt);
  const interval = Number(raw.intervalDays);
  const ease = Number(raw.ease);
  const reps = Number(raw.reps);
  const lapses = Number(raw.lapses);

  return {
    due: Number.isFinite(dueMs) ? iso(dueMs) : base.due,
    intervalDays: Number.isFinite(interval) ? clamp(interval, 0, MAX_INTERVAL_DAYS) : 0,
    ease: Number.isFinite(ease) ? round2(clamp(ease, MIN_EASE, MAX_EASE)) : base.ease,
    reps: Number.isFinite(reps) ? clamp(Math.round(reps), 0, 100000) : 0,
    lapses: Number.isFinite(lapses) ? clamp(Math.round(lapses), 0, 100000) : 0,
    lastRating: RATINGS.includes(raw.lastRating) ? raw.lastRating : null,
    lastReviewedAt: Number.isFinite(reviewedMs) ? iso(reviewedMs) : null,
  };
}

export function isDue(srs, now = Date.now()) {
  return Date.parse(srs?.due) <= now;
}

/**
 * Bir sonraki tekrarı hesaplar.
 * - again: 10 dakika sonra yeniden öğrenme; kolaylık düşer.
 * - hard:  yeni kartlarda 12 saat, sonrasında aralığı yavaşça büyütür.
 * - good:  yeni kartlarda 1 gün, ikinci başarıda 3 gün, sonra aralık × kolaylık.
 * - easy:  yeni kartlarda 4 gün, sonrasında daha hızlı büyüme; kolaylık artar.
 */
export function scheduleReview(srs, rating, now = Date.now()) {
  if (!RATINGS.includes(rating)) throw new Error(`Unknown rating: ${rating}`);

  const prev = normalizeSRS(srs, now);
  const prevInterval = prev.intervalDays;
  const prevEase = prev.ease;
  const easyEase = round2(Math.min(MAX_EASE, prevEase + 0.15));
  let { ease, reps, lapses, intervalDays } = prev;

  // Olası aralıklar: her zaman again < hard < good < easy sırasını korumak için önce hesaplanır.
  const againInterval = clamp(10 / (24 * 60), 1 / 144, MAX_INTERVAL_DAYS); // 10 dakika
  const hardBase = prevInterval < 1 ? 0.5 : Math.max(prevInterval + 1, Math.round(prevInterval * 1.2));
  const goodBase = prevInterval < 1 ? 1 : prevInterval < 2 ? 3 : Math.round(prevInterval * prevEase);
  const easyBase =
    prevInterval < 1 ? 4 : Math.max(prevInterval + 2, Math.round(prevInterval * easyEase * 1.3));

  const hardInterval = clamp(Math.min(hardBase, MAX_INTERVAL_DAYS - 2), Math.max(againInterval + 1 / 144, 0.5), MAX_INTERVAL_DAYS - 2);
  const goodMin = hardInterval < 1 ? 1 : hardInterval + 1;
  const goodInterval = clamp(Math.max(goodBase, goodMin), goodMin, MAX_INTERVAL_DAYS - 1);
  const easyMin = goodInterval + 1;
  const easyInterval = clamp(Math.max(easyBase, easyMin), easyMin, MAX_INTERVAL_DAYS);

  if (rating === 'again') {
    ease = round2(Math.max(MIN_EASE, ease - 0.2));
    reps = 0;
    lapses += 1;
    intervalDays = againInterval;
  } else if (rating === 'hard') {
    ease = round2(Math.max(MIN_EASE, ease - 0.15));
    reps += 1;
    intervalDays = hardInterval;
  } else if (rating === 'good') {
    reps += 1;
    intervalDays = goodInterval;
  } else {
    ease = easyEase;
    reps += 1;
    intervalDays = easyInterval;
  }

  intervalDays = clamp(intervalDays, 1 / 144, MAX_INTERVAL_DAYS);

  return {
    due: iso(now + Math.round(intervalDays * DAY_MS)),
    intervalDays,
    ease,
    reps,
    lapses,
    lastRating: rating,
    lastReviewedAt: iso(now),
  };
}

/** Değerlendirme butonlarındaki aralık önizlemeleri için dört olası sonucu döndürür. */
export function previewSchedule(srs, now = Date.now()) {
  return Object.fromEntries(RATINGS.map((rating) => [rating, scheduleReview(srs, rating, now)]));
}
