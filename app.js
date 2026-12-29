// Lumo — uygulama denetleyicisi: durum, görünümler, formlar, çalışma ve quiz akışları.
import {
  loadState,
  saveState,
  exportData,
  importDecks,
  ImportError,
  DECK_COLORS,
  colorValue,
  uid,
  LIMITS,
  MAX_IMPORT_BYTES,
  parseCardLines,
} from './storage.js';
import { RATINGS, RATING_KEYS, createSRS, scheduleReview, previewSchedule, isDue } from './srs.js';
import {
  LANGUAGES,
  getLocale,
  t,
  formatShortDuration,
  formatDue,
  formatFullDate,
} from './i18n.js';
import { icon, escapeHTML, slugify, showToast } from './ui.js';

/* ------------------------------------------------------------------ */
/* Durum                                                               */
/* ------------------------------------------------------------------ */
const prefersDark =
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
let state = loadState({ theme: prefersDark ? 'dark' : 'light', language: 'tr' });
// İlk açılışta yüklenen örnek desteyi hemen kalıcı hale getir (bozuk kayıt da böylece onarılır).
saveState(state);

const ui = {
  view: 'overview',
  search: '',
  filters: { deckId: 'all', status: 'all' },
};

let modal = null;
let modalReturnFocus = null;
let session = null; // { type:'study', ... } | { type:'quiz', ... }
let sessionReturnFocus = null;
let storageWarned = false;

const RATING_LABEL_KEYS = {
  again: 'study.rateAgain',
  hard: 'study.rateHard',
  good: 'study.rateGood',
  easy: 'study.rateEasy',
};

const T = (key, params) => t(state.settings.language, key, params);
const lang = () => state.settings.language;
const esc = escapeHTML;

/* ------------------------------------------------------------------ */
/* Yardımcılar                                                         */
/* ------------------------------------------------------------------ */
function getDeck(id) {
  return state.decks.find((d) => d.id === id) || null;
}

function getCard(id) {
  return state.cards.find((c) => c.id === id) || null;
}

function deckCards(deckId) {
  return state.cards.filter((c) => c.deckId === deckId);
}

function cardCount(n) {
  return T(n === 1 ? 'count.cardsOne' : 'count.cards', { count: n });
}

function dueCountNow(now = Date.now()) {
  return state.cards.filter((c) => isDue(c.srs, now)).length;
}

/** Aksan ve büyük/küçük harf duyarsız arama için metni sadeleştirir (Türkçe ı/İ dahil). */
function fold(value) {
  return String(value ?? '')
    .toLocaleLowerCase(getLocale(lang()))
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/ß/g, 'ss');
}

function shuffle(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function persist() {
  const ok = saveState(state);
  if (!ok && !storageWarned) {
    storageWarned = true;
    showToast(T('toast.storageError'), 'error');
  }
  return ok;
}

function syncBodyLock() {
  document.body.classList.toggle('session-open', Boolean(session));
  document.body.classList.toggle('modal-open', Boolean(modal));
}

function closeAllMenus() {
  document.querySelectorAll('details.menu[open]').forEach((d) => d.removeAttribute('open'));
}

function isTypingTarget(target) {
  return target instanceof HTMLElement && Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

/** İpucunu "Fince örnek cümle — Türkçe çeviri" biçiminden iki parçaya ayırır. */
function splitHint(hint) {
  const raw = String(hint ?? '');
  const sep = raw.indexOf('—');
  if (sep === -1) return { front: raw.trim(), translation: '' };
  return { front: raw.slice(0, sep).trim(), translation: raw.slice(sep + 1).trim() };
}

/** Fince metni tarayıcının yerleşik Web Speech API'siyle okur. */
function speakFinnish(text) {
  const clean = String(text ?? '').trim();
  if (!clean) return;
  if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
    showToast(T('study.ttsUnsupported'), 'info');
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.lang = 'fi-FI';
    const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
    const fiVoice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('fi'));
    if (fiVoice) utterance.voice = fiVoice;
    window.speechSynthesis.speak(utterance);
  } catch (error) {
    showToast(T('study.ttsUnsupported'), 'info');
  }
}

/* ------------------------------------------------------------------ */
/* Kabuk (sidebar + topbar + mobil gezinme)                            */
/* ------------------------------------------------------------------ */
function brandMark() {
  return `<span class="brand-mark">${icon('logo')}</span>`;
}

function renderShell() {
  const app = document.getElementById('app');
  if (!app) return;
  const isDark = state.settings.theme === 'dark';
  const themeLabel = T(isDark ? 'theme.toLight' : 'theme.toDark');

  app.innerHTML = `
    <div class="app-shell">
      <aside class="sidebar">
        <button type="button" class="brand" data-action="go-home" aria-label="Lumo — ${esc(T('nav.overview'))}">
          ${brandMark()}
          <span class="brand-text">
          <span class="brand-word">lumo<span class="brand-word-dot">.</span></span>
            <span class="brand-tagline">${esc(T('app.tagline'))}</span>
          </span>
        </button>

        <nav class="side-nav" aria-label="${esc(T('nav.label'))}">
          <p class="side-label">${esc(T('sidebar.library'))}</p>
          <button type="button" class="side-link" data-action="nav" data-view="overview">
            ${icon('overview')}<span>${esc(T('nav.overview'))}</span>
          </button>
          <button type="button" class="side-link" data-action="nav" data-view="cards">
            ${icon('cards')}<span>${esc(T('nav.cards'))}</span>
            <span class="side-count" id="sideCardCount">${state.cards.length}</span>
          </button>
        </nav>

        <div class="side-primary">
          <button type="button" class="btn btn-accent btn-block" data-action="new-deck">
            ${icon('plus')}<span>${esc(T('sidebar.newDeck'))}</span>
          </button>
          <button type="button" class="side-action" data-action="import-decks">
            ${icon('upload')}<span>${esc(T('sidebar.import'))}</span>
          </button>
          <button type="button" class="side-action" data-action="export-all">
            ${icon('download')}<span>${esc(T('sidebar.exportAll'))}</span>
          </button>
        </div>

        <div class="side-spacer"></div>

        <div class="side-tip">
          <span class="side-tip-icon">${icon('sparkle')}</span>
          <p class="side-tip-title">${esc(T('sidebar.shortcutTitle'))}</p>
          <p class="side-tip-body">${esc(T('sidebar.shortcutBody'))}</p>
        </div>

        <div class="side-foot"><span class="side-dot" aria-hidden="true"></span><span>${esc(T('sidebar.local'))}</span></div>
      </aside>

      <div class="workspace">
        <header class="topbar">
          <div class="topbar-main">
            <button type="button" class="mobile-brand" data-action="go-home" aria-label="Lumo — ${esc(T('nav.overview'))}">
              ${brandMark()}
              <span class="brand-word">lumo<span class="brand-word-dot">.</span></span>
            </button>

            <div class="search-box" role="search">
              <span class="search-icon">${icon('search')}</span>
              <input id="searchInput" type="search" autocomplete="off" spellcheck="false"
                value="${esc(ui.search)}" placeholder="${esc(T('search.placeholder'))}"
                aria-label="${esc(T('search.label'))}">
              <button type="button" class="search-clear" id="searchClear" data-action="clear-search"
                aria-label="${esc(T('search.clear'))}" title="${esc(T('search.clear'))}" ${ui.search ? '' : 'hidden'}>
                ${icon('x')}
              </button>
            </div>

            <div class="topbar-actions">
              <button type="button" class="icon-btn" id="themeToggle" data-action="toggle-theme"
                aria-label="${esc(themeLabel)}" title="${esc(themeLabel)}">
                ${icon(isDark ? 'sun' : 'moon')}
              </button>
              <div class="lang-switch" role="group" aria-label="${esc(T('lang.label'))}">
                ${LANGUAGES.map(
                  (code) =>
                    `<button type="button" class="lang-btn" data-action="set-lang" data-lang="${code}" lang="${code}" aria-pressed="false">${code.toUpperCase()}</button>`,
                ).join('')}
              </div>
            </div>
          </div>
        </header>

        <main id="view" class="view" tabindex="-1"></main>
      </div>

      <nav class="mobile-nav" aria-label="${esc(T('nav.label'))}">
        <button type="button" class="mobile-nav-item" data-action="nav" data-view="overview">
          ${icon('overview')}<span>${esc(T('nav.overview'))}</span>
        </button>
        <button type="button" class="mobile-nav-item" data-action="nav" data-view="cards">
          ${icon('cards')}<span>${esc(T('nav.cards'))}</span>
        </button>
        <button type="button" class="mobile-nav-item mobile-nav-add" data-action="new-deck">
          <span class="mobile-add-icon">${icon('plus')}</span><span>${esc(T('sidebar.newDeck'))}</span>
        </button>
        <button type="button" class="mobile-nav-item" data-action="import-decks">
          ${icon('upload')}<span>${esc(T('sidebar.import'))}</span>
        </button>
      </nav>
    </div>`;

  syncShell();
}

/** Kabuktaki aktif gezinme, tema, dil, arama ve sayaç durumlarını eşitler. */
function syncShell() {
  document.querySelectorAll('.side-link[data-view], .mobile-nav-item[data-view]').forEach((btn) => {
    const active = btn.dataset.view === ui.view;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  const count = document.getElementById('sideCardCount');
  if (count) count.textContent = String(state.cards.length);

  const input = document.getElementById('searchInput');
  if (input && input.value !== ui.search) input.value = ui.search;
  const clear = document.getElementById('searchClear');
  if (clear) clear.hidden = !ui.search;

  const isDark = state.settings.theme === 'dark';
  const themeBtn = document.getElementById('themeToggle');
  if (themeBtn) {
    const label = T(isDark ? 'theme.toLight' : 'theme.toDark');
    themeBtn.innerHTML = icon(isDark ? 'sun' : 'moon');
    themeBtn.setAttribute('aria-label', label);
    themeBtn.title = label;
  }

  document.querySelectorAll('.lang-btn').forEach((btn) => {
    const active = btn.dataset.lang === lang();
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

/* ------------------------------------------------------------------ */
/* Görünüm yönlendirme                                                 */
/* ------------------------------------------------------------------ */
function renderView() {
  const view = document.getElementById('view');
  if (!view) return;
  const now = Date.now();
  if (ui.view === 'cards') view.innerHTML = renderCardsView(now);
  else if (ui.search.trim()) view.innerHTML = renderSearchView(now);
  else view.innerHTML = renderOverview(now);
  syncShell();
}

function scrollWindowTop() {
  window.scrollTo({ top: 0, behavior: 'auto' });
}

/** Genel gezinme: aramayı ve filtreleri sıfırlar; marka/sekme tıklamalarında öngörülebilir sonuç verir. */
function navigate(view) {
  if (view !== 'overview' && view !== 'cards') return;
  ui.view = view;
  ui.search = '';
  ui.filters = { deckId: 'all', status: 'all' };
  renderView();
  scrollWindowTop();
}

function setLanguage(next) {
  if (!LANGUAGES.includes(next) || next === state.settings.language) return;
  state.settings.language = next;
  document.documentElement.lang = next;
  persist();
  renderShell();
  renderView();
  const btn = document.querySelector(`.lang-btn[data-lang="${next}"]`);
  if (btn) btn.focus({ preventScroll: true });
}

function toggleTheme() {
  state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = state.settings.theme;
  persist();
  syncShell();
}

/* ------------------------------------------------------------------ */
/* Genel bakış                                                         */
/* ------------------------------------------------------------------ */
function renderOverview(now) {
  const due = dueCountNow(now);
  const total = state.cards.length;
  const mature = state.cards.filter((c) => c.srs.intervalDays >= 21).length;
  const title =
    due > 0
      ? T(due === 1 ? 'overview.titleDueOne' : 'overview.titleDue', { count: due })
      : T('overview.titleClear');
  const subtitle = due > 0 ? T('overview.subtitleDue') : T('overview.subtitleClear');
  const ctaLabel = due > 0 ? T('overview.startReview') : T('overview.startAhead');

  const decksHtml = state.decks.length
    ? `<div class="deck-grid">${state.decks.map((d) => renderDeckCard(d, now)).join('')}</div>`
    : `<div class="empty-state">
        <div class="empty-art">${icon('cards')}</div>
        <h2 class="empty-title">${esc(T('overview.emptyTitle'))}</h2>
        <p class="empty-text">${esc(T('overview.emptyBody'))}</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-primary" data-action="new-deck">${icon('plus')} ${esc(T('overview.newDeck'))}</button>
        </div>
      </div>`;

  return `
    <section class="hero" aria-labelledby="heroTitle">
      <div class="hero-copy">
        <p class="eyebrow">${icon('sparkle')} ${esc(T('overview.eyebrow'))}</p>
        <h1 class="hero-title" id="heroTitle">${esc(title)}</h1>
        <p class="hero-sub">${esc(subtitle)}</p>
        <div class="hero-actions">
          <button type="button" class="btn btn-accent btn-lg" data-action="start-daily">
            ${icon('play')}<span>${esc(ctaLabel)}</span>${icon('arrowRight')}
          </button>
          <button type="button" class="btn btn-ghost-light btn-lg" data-action="new-deck">
            ${icon('plus')}<span>${esc(T('overview.newDeck'))}</span>
          </button>
        </div>
      </div>
      <div class="hero-art" aria-hidden="true">
        <span class="hero-orbit"></span>
        <span class="hero-mini hero-mini--back">${icon('sparkle')}</span>
        <span class="hero-mini hero-mini--mid"><span>${esc(T('overview.statTotal'))}</span><strong>${total}</strong></span>
        <div class="hero-mini hero-mini--front">
          <span class="hero-mini-label">${esc(T('overview.heroCardLabel'))}</span>
          <span class="hero-mini-count">${due > 0 ? due : icon('check')}</span>
          <span class="hero-mini-caption">${esc(due > 0 ? T('overview.heroCardDue') : T('overview.heroCardDone'))}</span>
        </div>
      </div>
    </section>

    <div class="stats-row">
      <div class="stat-card">
        <span class="stat-icon stat-icon--accent">${icon('clock')}</span>
        <span class="stat-info"><strong class="stat-value">${due}</strong><span class="stat-label">${esc(T('overview.statDue'))}</span></span>
      </div>
      <div class="stat-card">
        <span class="stat-icon stat-icon--teal">${icon('cards')}</span>
        <span class="stat-info"><strong class="stat-value">${total}</strong><span class="stat-label">${esc(T('overview.statTotal'))}</span></span>
      </div>
      <div class="stat-card">
        <span class="stat-icon stat-icon--amber">${icon('award')}</span>
        <span class="stat-info"><strong class="stat-value">${mature}</strong><span class="stat-label">${esc(T('overview.statMature'))}</span><span class="stat-hint">${esc(T('overview.statMatureHint'))}</span></span>
      </div>
    </div>

    <section class="section" aria-labelledby="decksTitle">
      <div class="section-head">
        <div>
          <p class="section-kicker">${esc(T('sidebar.library'))}</p>
          <h2 class="section-title" id="decksTitle">${esc(T('overview.decks'))} <span class="section-count">· ${state.decks.length}</span></h2>
        </div>
        ${state.decks.length ? `<button type="button" class="btn btn-secondary btn-sm" data-action="new-deck">${icon('plus')} ${esc(T('overview.newDeck'))}</button>` : ''}
      </div>
      ${decksHtml}
    </section>`;
}

function renderDeckCard(deck, now) {
  const cards = deckCards(deck.id);
  const total = cards.length;
  const due = cards.filter((c) => isDue(c.srs, now)).length;
  const studied = cards.filter((c) => Boolean(c.srs.lastReviewedAt)).length;
  const pct = total ? Math.round((studied / total) * 100) : 0;
  const progressLabel = T('deck.progressLabel', { studied, total });
  const name = esc(deck.name);

  return `
    <article class="deck-card" style="--deck-color:${colorValue(deck.color)}">
      <details class="menu deck-menu">
        <summary class="menu-trigger" aria-label="${esc(T('deck.menu'))}: ${name}" title="${esc(T('deck.menu'))}">${icon('more')}</summary>
        <div class="menu-panel">
          <button type="button" class="menu-item" data-action="add-card" data-deck-id="${esc(deck.id)}">${icon('plus')}<span>${esc(T('deck.addCard'))}</span></button>
          <button type="button" class="menu-item" data-action="bulk-add" data-deck-id="${esc(deck.id)}">${icon('upload')}<span>${esc(T('deck.bulkAdd'))}</span></button>
          <button type="button" class="menu-item" data-action="edit-deck" data-deck-id="${esc(deck.id)}">${icon('edit')}<span>${esc(T('deck.edit'))}</span></button>
          <button type="button" class="menu-item" data-action="export-deck" data-deck-id="${esc(deck.id)}">${icon('download')}<span>${esc(T('deck.export'))}</span></button>
          <div class="menu-sep"></div>
          <button type="button" class="menu-item menu-item--danger" data-action="delete-deck" data-deck-id="${esc(deck.id)}">${icon('trash')}<span>${esc(T('deck.delete'))}</span></button>
        </div>
      </details>

      <div class="deck-cover">
        <span class="deck-cover-icon">${icon('cards')}</span>
        <span class="deck-cover-label">${esc(T(`color.${deck.color}`))}</span>
      </div>

      <div class="deck-body">
        <h3 class="deck-name">
          <button type="button" class="deck-name-btn" data-action="open-deck" data-deck-id="${esc(deck.id)}" title="${name}">${name}</button>
        </h3>
        <p class="deck-desc">${deck.description ? esc(deck.description) : `<span class="deck-desc-empty">${esc(T('deck.noDescription'))}</span>`}</p>
        <div class="deck-meta">
          <span class="deck-pill ${due > 0 ? 'deck-pill--due' : 'deck-pill--ok'}">
            ${icon(due > 0 ? 'clock' : 'check')}${esc(due > 0 ? T('deck.dueBadge', { count: due }) : T('deck.caughtUp'))}
          </span>
          <span class="deck-total">${esc(cardCount(total))}</span>
        </div>
        <div class="deck-progress" role="img" aria-label="${esc(progressLabel)}"><span style="width:${pct}%"></span></div>
        <p class="deck-progress-text">${esc(progressLabel)}</p>
        <div class="deck-actions">
          <button type="button" class="btn btn-primary btn-study" data-action="study" data-deck-id="${esc(deck.id)}">
            ${icon('play')}<span>${esc(T('deck.study'))}</span>
          </button>
          <button type="button" class="btn btn-soft btn-quiz" data-action="quiz" data-deck-id="${esc(deck.id)}">
            ${icon('quiz')}<span>${esc(T('deck.quiz'))}</span>
          </button>
        </div>
      </div>
    </article>`;
}

/* ------------------------------------------------------------------ */
/* Kart listesi, kart görünümü ve arama                                */
/* ------------------------------------------------------------------ */
function renderCardRow(card, now) {
  const deck = getDeck(card.deckId);
  const due = isDue(card.srs, now);
  const dueLabel = due ? T('due.due') : `${T('cards.nextReview')}: ${formatDue(card.srs.due, lang(), now)}`;
  const absoluteTitle = T('due.absoluteTitle', { date: formatFullDate(card.srs.due, lang()) });
  const deckName = deck ? deck.name : T('common.unknownDeck');

  return `
    <article class="card-row" style="--deck-color:${colorValue(deck?.color)}">
      <div class="card-row-main">
        <div class="card-row-meta">
          <span class="deck-tag"><span class="deck-tag-dot"></span>${esc(deckName)}</span>
          <span class="due-badge ${due ? 'is-due' : 'is-scheduled'}" title="${esc(absoluteTitle)}">
            ${icon(due ? 'clock' : 'calendar')}<span>${esc(dueLabel)}</span>
          </span>
        </div>
        <div class="card-pair">
          <div class="card-field">
            <span class="field-label">${esc(T('cards.front'))}</span>
            <p class="card-front-text">${esc(card.front)}</p>
          </div>
          <span class="card-arrow" aria-hidden="true">${icon('arrowRight')}</span>
          <div class="card-field">
            <span class="field-label">${esc(T('cards.back'))}</span>
            <p class="card-back-text">${esc(card.back)}</p>
            ${card.hint ? `<p class="card-hint-text"><span>${esc(T('study.hintLabel'))}:</span> ${esc(card.hint)}</p>` : ''}
          </div>
        </div>
      </div>
      <div class="card-row-actions">
        <button type="button" class="icon-btn icon-btn--sm" data-action="edit-card" data-card-id="${esc(card.id)}"
          aria-label="${esc(T('common.edit'))}" title="${esc(T('common.edit'))}">${icon('edit')}</button>
        <button type="button" class="icon-btn icon-btn--sm icon-btn--danger" data-action="delete-card" data-card-id="${esc(card.id)}"
          aria-label="${esc(T('common.delete'))}" title="${esc(T('common.delete'))}">${icon('trash')}</button>
      </div>
    </article>`;
}

function renderDeckOptions(selectedId) {
  return state.decks
    .map(
      (d) =>
        `<option value="${esc(d.id)}" ${d.id === selectedId ? 'selected' : ''}>${esc(d.name)}</option>`,
    )
    .join('');
}

function renderCardsView(now) {
  const total = state.cards.length;
  if (ui.filters.deckId !== 'all' && !getDeck(ui.filters.deckId)) {
    ui.filters.deckId = 'all';
  }

  const query = ui.search.trim();
  const fq = fold(query);
  const { deckId, status } = ui.filters;

  const list = state.cards
    .filter((card) => {
      if (deckId !== 'all' && card.deckId !== deckId) return false;
      if (status === 'due' && !isDue(card.srs, now)) return false;
      if (status === 'scheduled' && isDue(card.srs, now)) return false;
      if (!fq) return true;
      const deck = getDeck(card.deckId);
      return (
        fold(card.front).includes(fq) ||
        fold(card.back).includes(fq) ||
        fold(card.hint).includes(fq) ||
        fold(deck?.name).includes(fq)
      );
    })
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  const addButton =
    state.decks.length > 0
      ? `<button type="button" class="btn btn-primary" data-action="add-card">${icon('plus')} ${esc(T('cards.new'))}</button>`
      : `<button type="button" class="btn btn-primary" data-action="new-deck">${icon('plus')} ${esc(T('overview.newDeck'))}</button>`;

  const head = `
    <div class="view-head view-head--row">
      <div>
        <p class="eyebrow">${icon('cards')} ${esc(T('sidebar.library'))}</p>
        <h1 class="page-title">${esc(T('cards.title'))}</h1>
        <p class="page-sub">${esc(T('cards.subtitle'))}</p>
      </div>
      ${addButton}
    </div>`;

  if (total === 0) {
    return `${head}
      <div class="empty-state">
        <div class="empty-art">${icon('cards')}</div>
        <h2 class="empty-title">${esc(T('cards.emptyTitle'))}</h2>
        <p class="empty-text">${esc(T('cards.emptyBody'))}</p>
        <div class="empty-actions">
          ${state.decks.length > 0 ? `<button type="button" class="btn btn-primary" data-action="add-card">${icon('plus')} ${esc(T('cards.new'))}</button>` : `<button type="button" class="btn btn-primary" data-action="new-deck">${icon('plus')} ${esc(T('overview.newDeck'))}</button>`}
        </div>
      </div>`;
  }

  const filterBar = `
    <div class="filter-bar">
      <label class="select-field">
        <span class="sr-only">${esc(T('cards.filterDeck'))}</span>
        <span class="select-icon">${icon('folder')}</span>
        <select id="deckFilter" aria-label="${esc(T('cards.filterDeck'))}">
          <option value="all" ${deckId === 'all' ? 'selected' : ''}>${esc(T('cards.allDecks'))}</option>
          ${renderDeckOptions(deckId)}
        </select>
      </label>
      <label class="select-field">
        <span class="sr-only">${esc(T('cards.filterStatus'))}</span>
        <span class="select-icon">${icon('bolt')}</span>
        <select id="statusFilter" aria-label="${esc(T('cards.filterStatus'))}">
          <option value="all" ${status === 'all' ? 'selected' : ''}>${esc(T('cards.statusAll'))}</option>
          <option value="due" ${status === 'due' ? 'selected' : ''}>${esc(T('cards.statusDue'))}</option>
          <option value="scheduled" ${status === 'scheduled' ? 'selected' : ''}>${esc(T('cards.statusScheduled'))}</option>
        </select>
      </label>
      <p class="filter-count" aria-live="polite">${esc(T('cards.showing', { shown: list.length, total }))}</p>
    </div>`;

  if (list.length === 0) {
    return `${head}${filterBar}
      <div class="empty-state">
        <div class="empty-art">${icon('search')}</div>
        <h2 class="empty-title">${esc(T('cards.noMatchTitle'))}</h2>
        <p class="empty-text">${esc(T('cards.noMatchBody'))}</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-secondary" data-action="clear-card-filters">${icon('x')} ${esc(T('cards.clearFilters'))}</button>
        </div>
      </div>`;
  }

  return `${head}${filterBar}<div class="card-list">${list.map((c) => renderCardRow(c, now)).join('')}</div>`;
}

function renderSearchView(now) {
  const query = ui.search.trim();
  const fq = fold(query);
  const deckHits = state.decks.filter((d) => fold(d.name).includes(fq) || fold(d.description).includes(fq));
  const cardHits = state.cards
    .filter((c) => {
      const deck = getDeck(c.deckId);
      return (
        fold(c.front).includes(fq) ||
        fold(c.back).includes(fq) ||
        fold(c.hint).includes(fq) ||
        fold(deck?.name).includes(fq)
      );
    })
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  const head = `
    <div class="view-head">
      <p class="eyebrow">${icon('search')} ${esc(T('sidebar.library'))}</p>
      <h1 class="page-title">${esc(T('search.resultsTitle'))}</h1>
      <p class="page-sub">${esc(T('search.resultsFor'))} <mark>“${esc(query)}”</mark></p>
    </div>`;

  if (deckHits.length + cardHits.length === 0) {
    return `${head}
      <div class="empty-state">
        <div class="empty-art">${icon('search')}</div>
        <h2 class="empty-title">${esc(T('search.noResultsTitle'))}</h2>
        <p class="empty-text">${esc(T('search.noResultsBody'))}</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-secondary" data-action="clear-search">${icon('x')} ${esc(T('search.clear'))}</button>
        </div>
      </div>`;
  }

  const deckSection = deckHits.length
    ? `<section class="section" aria-labelledby="searchDecksTitle">
        <div class="section-head">
          <h2 class="section-title" id="searchDecksTitle">${esc(T('overview.decks'))} <span class="section-count">· ${deckHits.length}</span></h2>
        </div>
        <div class="deck-grid">${deckHits.map((d) => renderDeckCard(d, now)).join('')}</div>
      </section>`
    : '';

  const cardSection = cardHits.length
    ? `<section class="section" aria-labelledby="searchCardsTitle">
        <div class="section-head">
          <h2 class="section-title" id="searchCardsTitle">${esc(T('nav.cards'))} <span class="section-count">· ${cardHits.length}</span></h2>
          <button type="button" class="btn btn-secondary btn-sm" data-action="open-cards-search">${esc(T('search.openInCards'))} ${icon('arrowRight')}</button>
        </div>
        <div class="card-list">${cardHits.map((c) => renderCardRow(c, now)).join('')}</div>
      </section>`
    : '';

  return `${head}${deckSection}${cardSection}`;
}

/* ------------------------------------------------------------------ */
/* Modallar                                                            */
/* ------------------------------------------------------------------ */
function openModal(next) {
  closeAllMenus();
  if (!modal) modalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  modal = next;
  renderModal();
  syncBodyLock();
}

function closeModal({ restoreFocus = true } = {}) {
  if (!modal) return;
  modal = null;
  const root = document.getElementById('modalRoot');
  if (root) root.innerHTML = '';
  syncBodyLock();
  const target = modalReturnFocus;
  modalReturnFocus = null;
  if (restoreFocus && target && target.isConnected) {
    requestAnimationFrame(() => {
      if (target.isConnected) target.focus({ preventScroll: true });
    });
  }
}

function openDeckModal(mode, deckId = null) {
  if (mode === 'edit' && !getDeck(deckId)) return;
  openModal({ type: 'deck', mode, deckId });
}

function openCardModal(mode, cardId = null, deckId = null) {
  if (mode === 'edit') {
    if (!getCard(cardId)) return;
  } else if (state.decks.length === 0) {
    showToast(T('modal.noDecks'), 'info');
    return;
  }
  if (deckId && !getDeck(deckId)) deckId = null;
  openModal({ type: 'card', mode, cardId, deckId });
}

function openConfirm(kind, id) {
  if (kind === 'deck' && !getDeck(id)) return;
  if (kind === 'card' && !getCard(id)) return;
  openModal({ type: 'confirm', kind, id });
}

function renderModal() {
  const root = document.getElementById('modalRoot');
  if (!root) return;
  if (!modal) {
    root.innerHTML = '';
    return;
  }

  let html = '';
  if (modal.type === 'deck') html = renderDeckModal();
  else if (modal.type === 'card') html = renderCardModal();
  else if (modal.type === 'bulk') html = renderBulkModal();
  else if (modal.type === 'confirm') html = renderConfirmModal();

  if (!html) {
    modal = null;
    syncBodyLock();
    root.innerHTML = '';
    return;
  }

  root.innerHTML = html;
  requestAnimationFrame(() => {
    const target = root.querySelector('[data-autofocus]') || root.querySelector('.modal');
    if (target) target.focus({ preventScroll: true });
  });
}

function renderDeckModal() {
  const editing = modal.mode === 'edit';
  const deck = editing ? getDeck(modal.deckId) : null;
  if (editing && !deck) return '';
  const selectedColor = deck?.color || DECK_COLORS[0].id;

  return `
    <div class="modal-layer" data-action="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle" tabindex="-1">
        <div class="modal-head">
          <div class="modal-heading">
            <span class="modal-icon">${icon(editing ? 'edit' : 'folder')}</span>
            <h2 class="modal-title" id="modalTitle">${esc(T(editing ? 'modal.deckEditTitle' : 'modal.deckNewTitle'))}</h2>
          </div>
          <button type="button" class="icon-btn icon-btn--ghost" data-action="close-modal" aria-label="${esc(T('common.close'))}">${icon('x')}</button>
        </div>
        <form data-form="deck" novalidate>
          <input type="hidden" name="id" value="${esc(deck?.id || '')}">
          <div class="form-field">
            <label for="deckName">${esc(T('modal.deckName'))}</label>
            <input id="deckName" name="name" type="text" maxlength="${LIMITS.deckName}" required autocomplete="off"
              placeholder="${esc(T('modal.deckNamePlaceholder'))}" value="${esc(deck?.name || '')}" data-autofocus>
          </div>
          <div class="form-field">
            <label for="deckDesc">${esc(T('modal.deckDesc'))} <span class="label-optional">${esc(T('common.optional'))}</span></label>
            <textarea id="deckDesc" name="description" rows="2" maxlength="${LIMITS.deckDesc}"
              placeholder="${esc(T('modal.deckDescPlaceholder'))}">${esc(deck?.description || '')}</textarea>
          </div>
          <fieldset class="form-field">
            <legend>${esc(T('modal.deckColor'))}</legend>
            <div class="color-picker">
              ${DECK_COLORS.map(
                (c) => `
                  <label class="color-option">
                    <input type="radio" name="color" value="${c.id}" ${selectedColor === c.id ? 'checked' : ''}>
                    <span class="color-swatch" style="--swatch:${c.value}">${icon('check')}</span>
                    <span class="color-name">${esc(T(`color.${c.id}`))}</span>
                  </label>`,
              ).join('')}
            </div>
          </fieldset>
          <p class="form-error" role="alert" hidden></p>
          <div class="modal-foot">
            <button type="button" class="btn btn-secondary" data-action="close-modal">${esc(T('common.cancel'))}</button>
            <button type="submit" class="btn btn-primary">${esc(T(editing ? 'modal.deckSubmitEdit' : 'modal.deckSubmitNew'))}</button>
          </div>
        </form>
      </div>
    </div>`;
}

function renderCardModal() {
  const editing = modal.mode === 'edit';
  const card = editing ? getCard(modal.cardId) : null;
  if (editing && !card) return '';
  if (!editing && state.decks.length === 0) return '';

  const selectedDeckId =
    card?.deckId || (modal.deckId && getDeck(modal.deckId) ? modal.deckId : state.decks[0].id);

  return `
    <div class="modal-layer" data-action="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle" tabindex="-1">
        <div class="modal-head">
          <div class="modal-heading">
            <span class="modal-icon">${icon(editing ? 'edit' : 'cards')}</span>
            <h2 class="modal-title" id="modalTitle">${esc(T(editing ? 'modal.cardEditTitle' : 'modal.cardNewTitle'))}</h2>
          </div>
          <button type="button" class="icon-btn icon-btn--ghost" data-action="close-modal" aria-label="${esc(T('common.close'))}">${icon('x')}</button>
        </div>
        <form data-form="card" novalidate>
          <input type="hidden" name="id" value="${esc(card?.id || '')}">
          <div class="form-field">
            <label for="cardDeckSelect">${esc(T('modal.cardDeck'))}</label>
            <select id="cardDeckSelect" name="deckId" required>${renderDeckOptions(selectedDeckId)}</select>
            ${editing ? '' : `<button type="button" class="bulk-link" data-action="bulk-add" data-deck-id="${esc(selectedDeckId)}">${icon('upload')}<span>${esc(T('bulk.open'))}</span></button>`}
          </div>
          <div class="form-field">
            <label for="cardFront">${esc(T('modal.cardFront'))}</label>
            <textarea id="cardFront" name="front" rows="3" maxlength="${LIMITS.front}" required
              placeholder="${esc(T('modal.cardFrontPlaceholder'))}" data-autofocus>${esc(card?.front || '')}</textarea>
          </div>
          <div class="form-field">
            <label for="cardBack">${esc(T('modal.cardBack'))}</label>
            <textarea id="cardBack" name="back" rows="3" maxlength="${LIMITS.back}" required
              placeholder="${esc(T('modal.cardBackPlaceholder'))}">${esc(card?.back || '')}</textarea>
          </div>
          <div class="form-field">
            <label for="cardHint">${esc(T('modal.cardHint'))} <span class="label-optional">${esc(T('common.optional'))}</span></label>
            <textarea id="cardHint" name="hint" rows="2" maxlength="${LIMITS.hint}"
              placeholder="${esc(T('modal.cardHintPlaceholder'))}">${esc(card?.hint || '')}</textarea>
          </div>
          <p class="form-error" role="alert" hidden></p>
          <div class="modal-foot">
            <button type="button" class="btn btn-secondary" data-action="close-modal">${esc(T('common.cancel'))}</button>
            <button type="submit" class="btn btn-primary">${esc(T(editing ? 'modal.cardSubmitEdit' : 'modal.cardSubmitNew'))}</button>
          </div>
        </form>
      </div>
    </div>`;
}

function renderConfirmModal() {
  const { kind, id } = modal;
  const isDeck = kind === 'deck';
  const deck = isDeck ? getDeck(id) : null;
  const card = !isDeck ? getCard(id) : null;
  if ((isDeck && !deck) || (!isDeck && !card)) return '';

  const title = T(isDeck ? 'modal.deckDeleteTitle' : 'modal.cardDeleteTitle');
  const body = isDeck
    ? T('modal.deckDeleteBody', { name: esc(deck.name), count: deckCards(deck.id).length })
    : T('modal.cardDeleteBody');

  return `
    <div class="modal-layer" data-action="modal-backdrop">
      <div class="modal modal--confirm" role="alertdialog" aria-modal="true" aria-labelledby="modalTitle" aria-describedby="confirmText" tabindex="-1">
        <div class="modal-head">
          <div class="modal-heading">
            <span class="modal-icon modal-icon--danger">${icon('trash')}</span>
            <h2 class="modal-title" id="modalTitle">${esc(title)}</h2>
          </div>
          <button type="button" class="icon-btn icon-btn--ghost" data-action="close-modal" aria-label="${esc(T('common.close'))}">${icon('x')}</button>
        </div>
        <div class="confirm-body">
          <p class="confirm-text" id="confirmText">${body}</p>
        </div>
        <div class="confirm-actions">
          <button type="button" class="btn btn-secondary" data-action="close-modal" data-autofocus>${esc(T('common.cancel'))}</button>
          <button type="button" class="btn btn-danger" data-action="confirm-delete" data-kind="${kind}" data-id="${esc(id)}">${icon('trash')} ${esc(T('modal.deleteConfirm'))}</button>
        </div>
      </div>
    </div>`;
}

function openBulkModal(deckId = null) {
  if (state.decks.length === 0) {
    showToast(T('modal.noDecks'), 'info');
    return;
  }
  const validDeckId = deckId && getDeck(deckId) ? deckId : null;
  openModal({ type: 'bulk', deckId: validDeckId });
}

function bulkPreviewHTML(parsed) {
  if (parsed.total === 0) return `<p class="bulk-empty">${esc(T('bulk.previewEmpty'))}</p>`;
  const rows = parsed.cards
    .map(
      (c, i) => `
        <li class="bulk-row">
          <span class="bulk-num">${i + 1}</span>
          <div class="bulk-row-main">
            <p class="bulk-front">${esc(c.front)}</p>
            <p class="bulk-back">${esc(c.back)}</p>
            ${c.hint ? `<p class="bulk-hint"><span>${esc(T('bulk.hintShort'))}:</span> ${esc(c.hint)}</p>` : ''}
          </div>
        </li>`,
    )
    .join('');
  const count = `<p class="bulk-count">${esc(T('bulk.previewCount', { count: parsed.cards.length }))}</p>`;
  const skipped = parsed.skipped
    ? `<p class="bulk-warn">${icon('alert')}<span>${esc(T('bulk.skipped', { count: parsed.skipped }))}</span></p>`
    : '';
  return `${count}${skipped}${rows ? `<ol class="bulk-list">${rows}</ol>` : ''}`;
}

function renderBulkModal() {
  if (state.decks.length === 0) return '';
  const selectedDeckId = modal.deckId && getDeck(modal.deckId) ? modal.deckId : state.decks[0].id;

  return `
    <div class="modal-layer" data-action="modal-backdrop">
      <div class="modal modal--wide" role="dialog" aria-modal="true" aria-labelledby="modalTitle" tabindex="-1">
        <div class="modal-head">
          <div class="modal-heading">
            <span class="modal-icon">${icon('upload')}</span>
            <h2 class="modal-title" id="modalTitle">${esc(T('bulk.title'))}</h2>
          </div>
          <button type="button" class="icon-btn icon-btn--ghost" data-action="close-modal" aria-label="${esc(T('common.close'))}">${icon('x')}</button>
        </div>
        <form data-form="bulk" novalidate>
          <div class="form-field">
            <label for="bulkDeck">${esc(T('modal.cardDeck'))}</label>
            <select id="bulkDeck" name="deckId" required>${renderDeckOptions(selectedDeckId)}</select>
          </div>
          <div class="form-field">
            <label for="bulkText">${esc(T('bulk.label'))}</label>
            <p class="bulk-intro">${esc(T('bulk.intro'))}</p>
            <p class="bulk-format"><code>${esc(T('bulk.format'))}</code></p>
            <textarea id="bulkText" name="lines" rows="6" class="bulk-input" spellcheck="false" autocomplete="off"
              placeholder="${esc(T('bulk.placeholder'))}" data-autofocus></textarea>
          </div>
          <div class="bulk-preview">
            <p class="bulk-preview-title">${esc(T('bulk.previewTitle'))}</p>
            <div id="bulkPreview" aria-live="polite">${bulkPreviewHTML(parseCardLines(''))}</div>
          </div>
          <p class="form-error" role="alert" hidden></p>
          <div class="modal-foot">
            <button type="button" class="btn btn-secondary" data-action="close-modal">${esc(T('common.cancel'))}</button>
            <button type="submit" class="btn btn-primary" id="bulkSubmit" disabled>${icon('check')} ${esc(T('bulk.submit'))}</button>
          </div>
        </form>
      </div>
    </div>`;
}

function updateBulkPreview() {
  const textarea = document.getElementById('bulkText');
  const preview = document.getElementById('bulkPreview');
  const submit = document.getElementById('bulkSubmit');
  if (!textarea || !preview) return;
  const parsed = parseCardLines(textarea.value);
  preview.innerHTML = bulkPreviewHTML(parsed);
  if (submit) submit.disabled = parsed.cards.length === 0;
  const form = textarea.closest('form');
  if (form) clearFormError(form);
}

function clearFormError(form) {
  const box = form.querySelector('.form-error');
  if (!box) return;
  box.hidden = true;
  box.textContent = '';
}

function showFormError(form, message, fieldName = null) {
  const box = form.querySelector('.form-error');
  if (box) {
    box.textContent = message;
    box.hidden = false;
  }
  if (fieldName) {
    const field = form.elements.namedItem(fieldName);
    if (field && typeof field.focus === 'function') field.focus();
  }
}

function trapModalFocus(event) {
  const root = document.getElementById('modalRoot');
  const dialog = root?.querySelector('.modal');
  if (!dialog) return;
  const focusables = Array.from(
    dialog.querySelectorAll(
      'button:not([disabled]), input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.getClientRects().length > 0);
  if (focusables.length === 0) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !dialog.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last || !dialog.contains(active)) {
    event.preventDefault();
    first.focus();
  }
}

/* ------------------------------------------------------------------ */
/* Form gönderimleri ve silme onayı                                    */
/* ------------------------------------------------------------------ */
function handleFormSubmit(form) {
  clearFormError(form);
  const fd = new FormData(form);
  const val = (name) => String(fd.get(name) ?? '');

  if (form.dataset.form === 'bulk') {
    const deck = getDeck(val('deckId'));
    const parsed = parseCardLines(val('lines'));
    if (!deck) {
      showFormError(form, T('modal.noDecks'), 'deckId');
      return;
    }
    if (parsed.cards.length === 0) {
      showFormError(form, T('bulk.noneFound'), 'lines');
      return;
    }

    const nowMs = Date.now();
    const stamp = new Date(nowMs).toISOString();
    for (const item of parsed.cards) {
      state.cards.push({
        id: uid('card'),
        deckId: deck.id,
        front: item.front,
        back: item.back,
        hint: item.hint,
        createdAt: stamp,
        updatedAt: stamp,
        srs: createSRS(nowMs),
      });
    }
    deck.updatedAt = stamp;
    closeModal();
    persist();
    renderView();
    showToast(
      parsed.skipped
        ? T('toast.bulkAddedSkipped', { count: parsed.cards.length, skipped: parsed.skipped })
        : T('toast.bulkAdded', { count: parsed.cards.length }),
    );
    return;
  }

  if (form.dataset.form === 'deck') {
    const name = val('name').trim().replace(/\s+/g, ' ');
    const description = val('description').trim();
    const colorRaw = val('color');
    const color = DECK_COLORS.some((c) => c.id === colorRaw) ? colorRaw : 'coral';

    if (!name) {
      showFormError(form, T('modal.required'), 'name');
      return;
    }
    if (name.length > LIMITS.deckName || description.length > LIMITS.deckDesc) {
      showFormError(form, T('modal.tooLong'));
      return;
    }

    const stamp = new Date().toISOString();
    const editing = modal?.mode === 'edit';
    const target = editing ? getDeck(modal.deckId) : null;
    if (editing && !target) {
      closeModal();
      return;
    }

    if (editing) {
      target.name = name;
      target.description = description;
      target.color = color;
      target.updatedAt = stamp;
      closeModal();
      persist();
      renderView();
      showToast(T('toast.deckUpdated'));
    } else {
      state.decks.unshift({
        id: uid('deck'),
        name,
        description,
        color,
        createdAt: stamp,
        updatedAt: stamp,
      });
      closeModal();
      persist();
      renderView();
      showToast(T('toast.deckCreated', { name }));
    }
    return;
  }

  if (form.dataset.form === 'card') {
    const deckId = val('deckId');
    const deck = getDeck(deckId);
    const front = val('front').trim();
    const back = val('back').trim();
    const hint = val('hint').trim();

    if (!deck) {
      showFormError(form, T('modal.noDecks'), 'deckId');
      return;
    }
    if (!front) {
      showFormError(form, T('modal.required'), 'front');
      return;
    }
    if (!back) {
      showFormError(form, T('modal.required'), 'back');
      return;
    }
    if (front.length > LIMITS.front || back.length > LIMITS.back || hint.length > LIMITS.hint) {
      showFormError(form, T('modal.tooLong'));
      return;
    }

    const stamp = new Date().toISOString();
    const editing = modal?.mode === 'edit';
    const existing = editing ? getCard(modal.cardId) : null;
    if (editing && !existing) {
      closeModal();
      return;
    }

    if (editing) {
      const oldDeck = getDeck(existing.deckId);
      existing.deckId = deckId;
      existing.front = front;
      existing.back = back;
      existing.hint = hint;
      existing.updatedAt = stamp;
      deck.updatedAt = stamp;
      if (oldDeck && oldDeck.id !== deckId) oldDeck.updatedAt = stamp;
      closeModal();
      persist();
      renderView();
      showToast(T('toast.cardUpdated'));
      return;
    }

    // Yeni kart: SRS zamanlaması şimdi başlar.
    const nowMs = Date.now();
    state.cards.push({
      id: uid('card'),
      deckId,
      front,
      back,
      hint,
      createdAt: stamp,
      updatedAt: stamp,
      srs: createSRS(nowMs),
    });
    deck.updatedAt = stamp;

    // Boş bir çalışma ekranından kart eklenmişse oturumu yeni kartla yeniden başlat.
    const wasEmptyStudy = Boolean(session && session.type === 'study' && session.empty);
    const studyDeckId = session?.type === 'study' ? session.deckId : null;
    const studyMode = session?.type === 'study' ? session.mode : 'due';

    closeModal();
    persist();
    renderView();
    if (wasEmptyStudy && (studyDeckId === null || studyDeckId === deckId)) {
      startStudy(studyDeckId, { mode: studyMode === 'all' ? 'all' : 'due' });
    }
    showToast(T('toast.cardAdded'));
  }
}

function confirmDelete(kind, id) {
  if (kind === 'deck') {
    const deck = getDeck(id);
    if (!deck) {
      closeModal();
      return;
    }
    state.decks = state.decks.filter((d) => d.id !== id);
    state.cards = state.cards.filter((c) => c.deckId !== id);
    if (ui.filters.deckId === id) ui.filters.deckId = 'all';
    closeModal();
    persist();
    renderView();
    showToast(T('toast.deckDeleted'));
    return;
  }

  if (kind === 'card') {
    if (!getCard(id)) {
      closeModal();
      return;
    }
    state.cards = state.cards.filter((c) => c.id !== id);
    closeModal();
    persist();
    renderView();
    showToast(T('toast.cardDeleted'));
  }
}

/* ------------------------------------------------------------------ */
/* JSON içe / dışa aktarma                                             */
/* ------------------------------------------------------------------ */
function downloadFile(filename, content) {
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function exportDecks(deckId = null) {
  if (deckId) {
    const deck = getDeck(deckId);
    if (!deck) return;
    try {
      downloadFile(`lumo-${slugify(deck.name)}.json`, exportData(state, deckId));
      showToast(T('toast.exported'));
    } catch {
      showToast(T('toast.exportError'), 'error');
    }
    return;
  }

  if (state.decks.length === 0) {
    showToast(T('toast.exportEmpty'), 'info');
    return;
  }
  try {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadFile(`lumo-all-decks-${stamp}.json`, exportData(state));
    showToast(T('toast.exported'));
  } catch {
    showToast(T('toast.exportError'), 'error');
  }
}

function triggerImport() {
  const input = document.getElementById('importFile');
  if (!input) return;
  input.value = '';
  input.click();
}

async function handleImportFile(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  if (!file) return;
  try {
    if (file.size > MAX_IMPORT_BYTES) {
      showToast(T('toast.fileTooLarge'), 'error');
      return;
    }
    const text = await file.text();
    const result = importDecks(text, state, Date.now());
    state.decks = result.decks;
    state.cards = result.cards;
    persist();
    renderView();
    showToast(T('toast.imported', { decks: result.deckCount, cards: result.cardCount }));
  } catch (error) {
    const code = error instanceof ImportError ? error.code : '';
    showToast(
      T(code === 'too_large' || code === 'invalid_file' ? 'toast.fileTooLarge' : 'toast.importError'),
      'error',
    );
  } finally {
    input.value = '';
  }
}

/* ------------------------------------------------------------------ */
/* Oturum katmanı — ortak yardımcılar                                  */
/* ------------------------------------------------------------------ */
function renderSessionTop({ title, kicker, counter = '', progress = null, closeLabel }) {
  return `
    <header class="session-top">
      <button type="button" class="icon-btn session-close" data-action="close-session"
        aria-label="${esc(closeLabel)}" title="${esc(closeLabel)}">${icon('x')}</button>
      <div class="session-heading">
        <span class="session-kicker">${esc(kicker)}</span>
        <h1 class="session-title">${esc(title)}</h1>
      </div>
      ${counter ? `<div class="session-counter">${esc(counter)}</div>` : ''}
    </header>
    ${
      progress
        ? `<div class="session-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${progress.total}" aria-valuenow="${progress.current}" aria-label="${esc(progress.label)}">
            <span style="width:${progress.pct}%"></span>
          </div>`
        : ''
    }`;
}

function focusOverlay() {
  const root = document.getElementById('overlayRoot');
  if (!root) return;
  const target =
    root.querySelector('#flashcard') ||
    root.querySelector('.session-card .btn-primary') ||
    root.querySelector('.quiz-option:not(:disabled)') ||
    root.querySelector('.quiz-next-row .btn') ||
    root.querySelector('.session-close');
  if (target) target.focus({ preventScroll: true });
}

function renderOverlay({ scroll = true, focus = true } = {}) {
  const root = document.getElementById('overlayRoot');
  if (!root) return;
  if (!session) {
    root.innerHTML = '';
    syncBodyLock();
    return;
  }
  root.innerHTML = session.type === 'study' ? renderStudy() : renderQuiz();
  syncBodyLock();
  if (scroll) {
    const scroller = root.querySelector('.session');
    if (scroller) scroller.scrollTop = 0;
  }
  if (focus) focusOverlay();
}

function closeSession() {
  const target = sessionReturnFocus;
  sessionReturnFocus = null;
  session = null;
  closeAllMenus();
  renderOverlay();
  // Çalışma sırasında güncellenen SRS tarihleri ve sayaçlar arkadaki görünüme hemen yansısın.
  renderView();
  if (target && target.isConnected) {
    target.focus({ preventScroll: true });
  } else {
    const view = document.getElementById('view');
    if (view) view.focus({ preventScroll: true });
  }
}

/* ------------------------------------------------------------------ */
/* Çalışma modu                                                        */
/* ------------------------------------------------------------------ */
function startStudy(deckId = null, { mode = 'due' } = {}) {
  const now = Date.now();
  let cards;
  if (deckId) {
    const deck = getDeck(deckId);
    if (!deck) {
      showToast(T('common.error'), 'error');
      return;
    }
    cards = deckCards(deckId);
  } else {
    cards = state.cards.slice();
  }

  const wantedMode = mode === 'all' ? 'all' : 'due';
  const queue =
    wantedMode === 'due'
      ? cards.filter((c) => isDue(c.srs, now)).sort((a, b) => Date.parse(a.srs.due) - Date.parse(b.srs.due))
      : shuffle(cards);

  if (!session) {
    sessionReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  closeAllMenus();
  if (modal) closeModal({ restoreFocus: false });

  session = {
    type: 'study',
    deckId: deckId || null,
    mode: wantedMode,
    queue: queue.map((c) => c.id),
    index: 0,
    flipped: false,
    results: [],
    finished: false,
    empty: queue.length === 0,
  };
  renderOverlay();
}

function studyHeader() {
  const deck = session.deckId ? getDeck(session.deckId) : null;
  const kicker = session.mode === 'all' ? T('study.earlyBadge') : T('study.kicker');
  const title = deck ? deck.name : session.mode === 'all' ? T('study.allTitle') : T('study.dailyTitle');
  return { deck, kicker, title };
}

function renderStudy() {
  const { deck, kicker, title } = studyHeader();
  if (session.empty) return renderStudyEmpty(deck, kicker, title);
  if (session.finished) return renderStudySummary(deck, kicker, title);

  const card = getCard(session.queue[session.index]);
  if (!card) {
    // Güvenlik ağı: kart oturum sırasında bulunamazsa oturumu bitir.
    session.finished = true;
    return renderStudySummary(deck, kicker, title);
  }

  const total = session.queue.length;
  const current = session.index + 1;
  const counter = T('study.progress', { current, total });
  const top = renderSessionTop({
    title,
    kicker,
    counter,
    progress: { current, total, pct: Math.round((current / total) * 100), label: counter },
    closeLabel: T('study.close'),
  });

  const cardDeck = deck || getDeck(card.deckId);
  const context = deck
    ? ''
    : `<div class="study-context"><span class="deck-tag" style="--deck-color:${colorValue(cardDeck?.color)}"><span class="deck-tag-dot"></span>${esc(cardDeck ? cardDeck.name : T('common.unknownDeck'))}</span></div>`;

  const hint = splitHint(card.hint);
  const frontHint = hint.front;
  const backTranslation = hint.translation;

  return `
    <div class="session">
      <div class="session-shell">
        ${top}
        <main class="study-stage${session.flipped ? ' is-flipped' : ''}">
          ${context}
          <div class="flashcard-wrap">
            <div class="flashcard" id="flashcard" data-action="flip" role="button" tabindex="0"
              aria-label="${esc(T('study.flipAria'))}">
              <div class="flashcard-inner">
                <section class="flash-face flash-face--front" aria-hidden="false">
                  <div class="face-meta">
                    <span>${esc(T('cards.front'))}</span>
                    <span class="face-meta-tools">
                      <button type="button" class="speak-btn" data-action="speak" data-text="${esc(card.front)}"
                        aria-label="${esc(T('study.speak'))}" title="${esc(T('study.speak'))}">${icon('volume')}</button>
                      <span class="face-meta-mark"></span>
                    </span>
                  </div>
                  <div class="face-content"><p class="face-text face-text--front">${esc(card.front)}</p></div>
                  ${
                    frontHint
                      ? `<div class="face-hint"><span class="face-hint-label">${icon('sparkle')}${esc(T('study.hintLabel'))}</span><p>${esc(frontHint)}</p></div>`
                      : ''
                  }
                  <div class="face-foot">
                    ${icon('rotate')}<span>${esc(T('study.flipHint'))}</span>
                    <span class="foot-or">${esc(T('study.or'))}</span><kbd>${esc(T('study.space'))}</kbd>
                  </div>
                </section>
                <section class="flash-face flash-face--back" aria-hidden="true">
                  <div class="face-meta"><span>${esc(T('cards.back'))}</span><span class="face-meta-mark"></span></div>
                  <div class="face-content">
                    <p class="face-text face-text--back">${esc(card.back)}</p>
                    ${backTranslation ? `<div class="face-hint face-hint--back"><p>— ${esc(backTranslation)}</p></div>` : ''}
                  </div>
                  <div class="face-foot">${icon('rotate')}<span>${esc(T('study.flipHintBack'))}</span></div>
                </section>
              </div>
            </div>
          </div>
          <div class="study-controls" id="studyControls">${renderStudyControls(card, Date.now())}</div>
          <p class="kbd-tip"><kbd>${esc(T('study.space'))}</kbd> <span>${esc(T('study.keyboardTip'))}</span></p>
        </main>
      </div>
    </div>`;
}

function renderStudyControls(card, now) {
  if (!session.flipped) {
    return `<div class="reveal-row">
      <button type="button" class="btn btn-primary btn-reveal" data-action="flip">
        ${icon('eye')}<span>${esc(T('study.flip'))}</span><kbd class="kbd-on-dark">${esc(T('study.space'))}</kbd>
      </button>
    </div>`;
  }

  const preview = previewSchedule(card.srs, now);
  const defs = [
    { rating: 'again', desc: T('study.rateAgainHint') },
    { rating: 'hard', desc: T('study.rateHardHint') },
    { rating: 'good', desc: T('study.rateGoodHint') },
    { rating: 'easy', desc: T('study.rateEasyHint') },
  ];

  return `<div class="rating-panel">
    <p class="rating-prompt">${esc(T('study.ratePrompt'))}</p>
    <div class="rating-grid">
      ${defs
        .map(
          (d) => `
            <button type="button" class="rate-btn rate-btn--${d.rating}" data-action="rate" data-rating="${d.rating}">
              <span class="rate-head"><kbd>${RATING_KEYS[d.rating]}</kbd><span class="rate-name">${esc(T(RATING_LABEL_KEYS[d.rating]))}</span></span>
              <span class="rate-interval">${esc(formatShortDuration(preview[d.rating].intervalDays, lang()))}</span>
              <span class="rate-desc">${esc(d.desc)}</span>
            </button>`,
        )
        .join('')}
    </div>
  </div>`;
}

function renderStudyEmpty(deck, kicker, title) {
  const hasCards = deck ? deckCards(deck.id).length > 0 : state.cards.length > 0;
  const top = renderSessionTop({ title, kicker, closeLabel: T('study.close') });

  let emblem = 'check';
  let emblemClass = '';
  let heading = '';
  let body = '';
  let actions = '';
  const deckAttr = deck ? ` data-deck-id="${esc(deck.id)}"` : '';

  if (!hasCards) {
    emblem = 'cards';
    emblemClass = ' session-emblem--accent';
    heading = T('study.noCardsTitle');
    body = T('study.noCardsBody');
    const primary =
      state.decks.length > 0
        ? `<button type="button" class="btn btn-primary" data-action="add-card"${deckAttr} data-autofocus>${icon('plus')} ${esc(T('study.addCard'))}</button>`
        : `<button type="button" class="btn btn-primary" data-action="new-deck" data-autofocus>${icon('plus')} ${esc(T('overview.newDeck'))}</button>`;
    actions = `${primary}<button type="button" class="btn btn-secondary" data-action="close-session">${esc(T('common.close'))}</button>`;
  } else {
    heading = deck ? T('study.noDueTitle') : T('study.noDueDailyTitle');
    body = deck ? T('study.noDueBody') : T('study.noDueDailyBody');
    actions = `
      <button type="button" class="btn btn-primary" data-action="study-ahead"${deckAttr} data-autofocus>${icon('play')} ${esc(T('study.studyAll'))}</button>
      <button type="button" class="btn btn-secondary" data-action="add-card"${deckAttr}>${icon('plus')} ${esc(T('study.addCard'))}</button>`;
  }

  return `
    <div class="session">
      <div class="session-shell">
        ${top}
        <div class="session-center">
          <div class="session-card">
            <div class="session-emblem${emblemClass}">${icon(emblem)}</div>
            <h2 class="empty-title">${esc(heading)}</h2>
            <p class="empty-text">${esc(body)}</p>
            <div class="empty-actions">${actions}</div>
          </div>
        </div>
      </div>
    </div>`;
}

function renderStudySummary(deck, kicker, title) {
  const top = renderSessionTop({ title, kicker, closeLabel: T('study.close') });
  const counts = { again: 0, hard: 0, good: 0, easy: 0 };
  session.results.forEach((r) => {
    if (r.rating in counts) counts[r.rating] += 1;
  });

  return `
    <div class="session">
      <div class="session-shell">
        ${top}
        <div class="session-center">
          <div class="session-card">
            <div class="session-emblem">${icon('check')}</div>
            <h2 class="empty-title">${esc(T('study.summaryTitle'))}</h2>
            <p class="empty-text">${esc(T('study.summaryBody', { count: session.results.length }))}</p>
            <div class="summary-counts">
              ${RATINGS.map(
                (r) => `<div class="summary-count summary-count--${r}"><strong>${counts[r]}</strong><span>${esc(T(RATING_LABEL_KEYS[r]))}</span></div>`,
              ).join('')}
            </div>
            <div class="empty-actions">
              <button type="button" class="btn btn-primary" data-action="close-session" data-autofocus>${icon('arrowLeft')} ${esc(T('study.done'))}</button>
              <button type="button" class="btn btn-secondary" data-action="study-all"${deck ? ` data-deck-id="${esc(deck.id)}"` : ''}>${icon('rotate')} ${esc(T('study.againAll'))}</button>
              ${deck && canQuiz(deck.id) ? `<button type="button" class="btn btn-ghost" data-action="quiz" data-deck-id="${esc(deck.id)}">${icon('quiz')} ${esc(T('study.tryQuiz'))}</button>` : ''}
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

function flipCard() {
  if (!session || session.type !== 'study' || session.empty || session.finished) return;
  const card = getCard(session.queue[session.index]);
  if (!card) return;

  session.flipped = !session.flipped;
  const flashcard = document.getElementById('flashcard');
  if (!flashcard) {
    renderOverlay();
    return;
  }

  flashcard.classList.toggle('is-flipped', session.flipped);
  const stage = flashcard.closest('.study-stage');
  if (stage) stage.classList.toggle('is-flipped', session.flipped);
  const front = flashcard.querySelector('.flash-face--front');
  const back = flashcard.querySelector('.flash-face--back');
  if (front) front.setAttribute('aria-hidden', String(session.flipped));
  if (back) back.setAttribute('aria-hidden', String(!session.flipped));
  flashcard.setAttribute('aria-label', T(session.flipped ? 'study.flipBackAria' : 'study.flipAria'));

  const controls = document.getElementById('studyControls');
  if (controls) controls.innerHTML = renderStudyControls(card, Date.now());
  flashcard.focus({ preventScroll: true });
}

function handleRate(rating) {
  if (!session || session.type !== 'study' || session.empty || session.finished || !session.flipped) return;
  if (!RATINGS.includes(rating)) return;

  const cardId = session.queue[session.index];
  const card = getCard(cardId);
  if (!card) {
    session.index += 1;
    session.flipped = false;
    if (session.index >= session.queue.length) session.finished = true;
    renderOverlay();
    return;
  }

  const nowMs = Date.now();
  const next = scheduleReview(card.srs, rating, nowMs);
  card.srs = next;
  card.updatedAt = new Date(nowMs).toISOString();

  session.results.push({ cardId, rating });
  session.index += 1;
  session.flipped = false;
  if (session.index >= session.queue.length) session.finished = true;

  persist();
  renderOverlay();
  showToast(T('study.nextToast', { when: formatDue(next.due, lang(), nowMs) }), 'info', 2400);
}

/* ------------------------------------------------------------------ */
/* Quiz modu                                                           */
/* ------------------------------------------------------------------ */
function canQuiz(deckId) {
  const cards = deckCards(deckId).filter((c) => c.front.trim() && c.back.trim());
  if (cards.length < 2) return false;
  const uniqueAnswers = new Set(cards.map((c) => c.back.trim().toLocaleLowerCase(getLocale(lang()))));
  return uniqueAnswers.size >= 2;
}

function buildQuizQuestions(deckId) {
  const cards = deckCards(deckId).filter((c) => c.front.trim() && c.back.trim());
  if (cards.length < 2) return [];
  const uniqueAnswers = new Set(cards.map((c) => c.back.trim().toLocaleLowerCase(getLocale(lang()))));
  if (uniqueAnswers.size < 2) return [];

  const chosen = shuffle(cards).slice(0, 10);
  const questions = [];

  for (const card of chosen) {
    const correct = card.back;
    const correctKey = correct.trim().toLocaleLowerCase(getLocale(lang()));
    const wrongPool = shuffle(cards.filter((c) => c.back.trim().toLocaleLowerCase(getLocale(lang())) !== correctKey));
    const seen = new Set();
    const distractors = [];
    for (const other of wrongPool) {
      const key = other.back.trim().toLocaleLowerCase(getLocale(lang()));
      if (seen.has(key)) continue;
      seen.add(key);
      distractors.push(other.back);
      if (distractors.length === 3) break;
    }
    if (distractors.length === 0) continue;
    const options = shuffle([correct, ...distractors]);
    questions.push({
      cardId: card.id,
      front: card.front,
      correct,
      options,
      correctIndex: options.indexOf(correct),
    });
  }
  return questions;
}

function startQuiz(deckId) {
  const deck = getDeck(deckId);
  if (!deck) return;
  const questions = buildQuizQuestions(deckId);
  if (questions.length === 0) {
    showToast(T('toast.needsTwo'), 'info');
    return;
  }

  if (!session) {
    sessionReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  closeAllMenus();
  if (modal) closeModal({ restoreFocus: false });

  session = {
    type: 'quiz',
    deckId,
    questions,
    index: 0,
    selected: null,
    answers: [],
    finished: false,
    empty: false,
  };
  renderOverlay();
}

function renderQuiz() {
  const deck = getDeck(session.deckId);
  const title = deck ? deck.name : T('quiz.title');
  if (session.finished) return renderQuizSummary(title);

  const total = session.questions.length;
  const current = session.index + 1;
  const q = session.questions[session.index];
  const counter = T('quiz.question', { current, total });
  const top = renderSessionTop({
    title,
    kicker: T('quiz.title'),
    counter,
    progress: { current, total, pct: Math.round((current / total) * 100), label: counter },
    closeLabel: T('quiz.close'),
  });

  const selected = session.selected;
  const answered = selected !== null;
  const isCorrect = answered && selected === q.correctIndex;
  const last = current === total;

  const options = q.options
    .map((opt, index) => {
      const letter = String.fromCharCode(65 + index);
      let cls = 'quiz-option';
      let mark = '';
      if (answered) {
        if (index === q.correctIndex) {
          cls += ' is-correct';
          mark = `<span class="option-mark" aria-hidden="true">${icon('check')}</span>`;
        } else if (index === selected) {
          cls += ' is-wrong';
          mark = `<span class="option-mark" aria-hidden="true">${icon('x')}</span>`;
        } else {
          cls += ' is-dimmed';
        }
      }
      return `<button type="button" class="${cls}" data-action="quiz-answer" data-index="${index}" ${answered ? 'disabled' : ''}
        aria-label="${esc(`${T('quiz.optionLabel', { letter })}: ${opt}`)}">
        <span class="option-letter" aria-hidden="true">${letter}</span>
        <span class="option-text">${esc(opt)}</span>
        ${mark}
      </button>`;
    })
    .join('');

  const feedback = answered
    ? `<div class="quiz-feedback ${isCorrect ? 'is-correct' : 'is-wrong'}" role="status">
        <span class="feedback-icon" aria-hidden="true">${icon(isCorrect ? 'check' : 'x')}</span>
        <div>
          <p class="feedback-title">${esc(T(isCorrect ? 'quiz.correct' : 'quiz.wrong'))}</p>
          ${isCorrect ? '' : `<p class="feedback-text">${esc(T('quiz.correctAnswer', { answer: q.correct }))}</p>`}
        </div>
      </div>`
    : '';

  return `
    <div class="session">
      <div class="session-shell">
        ${top}
        <main class="quiz-stage">
          <div class="quiz-card">
            <p class="quiz-eyebrow">${icon('quiz')} ${esc(T('quiz.prompt'))}</p>
            <h2 class="quiz-question">${esc(q.front)}</h2>
            <div class="quiz-options">${options}</div>
            ${feedback}
            ${
              answered
                ? `<div class="quiz-next-row"><button type="button" class="btn btn-primary" data-action="quiz-next">${esc(T(last ? 'quiz.seeResults' : 'quiz.next'))} ${icon('arrowRight')}</button></div>`
                : ''
            }
          </div>
        </main>
      </div>
    </div>`;
}

function renderQuizSummary(title) {
  const total = session.answers.length;
  const correct = session.answers.filter((a) => a.correct).length;
  const percent = total ? Math.round((correct / total) * 100) : 0;
  const wrong = session.answers.filter((a) => !a.correct);
  const message = percent === 100 ? T('quiz.perfect') : percent >= 70 ? T('quiz.good') : T('quiz.keepGoing');
  const top = renderSessionTop({ title, kicker: T('quiz.title'), closeLabel: T('quiz.close') });

  const mistakes = wrong.length
    ? `<div class="review-card">
        <h3 class="review-title">${esc(T('quiz.reviewTitle'))}</h3>
        <div class="review-list">
          ${wrong
            .map(
              (a) => `
                <div class="review-item">
                  <p class="review-q">${esc(a.question.front)}</p>
                  <div class="review-answers">
                    <span class="wrong-answer"><b>${esc(T('quiz.yourAnswer'))}:</b> ${esc(a.question.options[a.selected])}</span>
                    <span class="right-answer"><b>${esc(T('quiz.correctLabel'))}:</b> ${esc(a.question.correct)}</span>
                  </div>
                </div>`,
            )
            .join('')}
        </div>
      </div>`
    : '';

  return `
    <div class="session">
      <div class="session-shell">
        ${top}
        <main class="quiz-stage">
          <div class="quiz-summary">
            <div class="session-card">
              <div class="score-ring" style="--score:${percent}" role="img" aria-label="${esc(T('quiz.percent', { percent }))}">
                <span class="score-value" aria-hidden="true">${percent}<small>%</small></span>
              </div>
              <h2 class="empty-title">${esc(T('quiz.summaryTitle'))}</h2>
              <p class="quiz-message">${esc(message)}</p>
              <div class="quiz-scoreline">${icon('award')} ${esc(T('quiz.scoreLine', { correct, total }))}</div>
              <div class="empty-actions">
                <button type="button" class="btn btn-primary" data-action="quiz-retry" data-deck-id="${esc(session.deckId)}">${icon('rotate')} ${esc(T('quiz.retry'))}</button>
                <button type="button" class="btn btn-secondary" data-action="close-session">${esc(T('quiz.finish'))}</button>
              </div>
            </div>
            ${mistakes}
          </div>
        </main>
      </div>
    </div>`;
}

function answerQuiz(optionIndex) {
  if (!session || session.type !== 'quiz' || session.finished || session.selected !== null) return;
  const q = session.questions[session.index];
  if (!q || !Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= q.options.length) return;
  session.selected = optionIndex;
  session.answers.push({ question: q, selected: optionIndex, correct: optionIndex === q.correctIndex });
  renderOverlay();
}

function nextQuiz() {
  if (!session || session.type !== 'quiz' || session.selected === null) return;
  if (session.index + 1 >= session.questions.length) {
    session.finished = true;
    session.selected = null;
  } else {
    session.index += 1;
    session.selected = null;
  }
  renderOverlay();
}

/* ------------------------------------------------------------------ */
/* Eylem yönlendirici                                                  */
/* ------------------------------------------------------------------ */
function handleAction(action, el) {
  switch (action) {
    case 'go-home':
      navigate('overview');
      break;
    case 'nav':
      navigate(el.dataset.view);
      break;
    case 'toggle-theme':
      toggleTheme();
      break;
    case 'set-lang':
      setLanguage(el.dataset.lang);
      break;

    case 'new-deck':
      openDeckModal('new');
      break;
    case 'edit-deck':
      openDeckModal('edit', el.dataset.deckId);
      break;
    case 'delete-deck':
      openConfirm('deck', el.dataset.deckId);
      break;
    case 'export-deck':
      exportDecks(el.dataset.deckId);
      break;

    case 'add-card': {
      const preset =
        el.dataset.deckId || (ui.filters.deckId !== 'all' ? ui.filters.deckId : null);
      openCardModal('new', null, preset);
      break;
    }
    case 'bulk-add':
      openBulkModal(el.dataset.deckId || null);
      break;
    case 'edit-card':
      openCardModal('edit', el.dataset.cardId);
      break;
    case 'delete-card':
      openConfirm('card', el.dataset.cardId);
      break;

    case 'import-decks':
      triggerImport();
      break;
    case 'export-all':
      exportDecks();
      break;

    case 'clear-search':
      ui.search = '';
      renderView();
      {
        const input = document.getElementById('searchInput');
        if (input) input.focus({ preventScroll: true });
      }
      break;
    case 'open-cards-search':
      ui.view = 'cards';
      ui.filters = { deckId: 'all', status: 'all' };
      renderView();
      scrollWindowTop();
      break;
    case 'clear-card-filters':
      ui.search = '';
      ui.filters = { deckId: 'all', status: 'all' };
      renderView();
      break;
    case 'open-deck': {
      const id = el.dataset.deckId;
      if (!getDeck(id)) break;
      ui.view = 'cards';
      ui.search = '';
      ui.filters = { deckId: id, status: 'all' };
      renderView();
      scrollWindowTop();
      break;
    }

    case 'start-daily': {
      const now = Date.now();
      startStudy(null, { mode: dueCountNow(now) > 0 ? 'due' : 'all' });
      break;
    }
    case 'study':
      startStudy(el.dataset.deckId || null, { mode: 'due' });
      break;
    case 'study-ahead':
    case 'study-all':
      startStudy(el.dataset.deckId || null, { mode: 'all' });
      break;
    case 'quiz':
      startQuiz(el.dataset.deckId);
      break;

    case 'close-modal':
      closeModal();
      break;
    case 'confirm-delete':
      confirmDelete(el.dataset.kind, el.dataset.id);
      break;

    case 'close-session':
      closeSession();
      break;
    case 'flip':
      flipCard();
      break;
    case 'speak':
      speakFinnish(el.dataset.text);
      break;
    case 'rate':
      handleRate(el.dataset.rating);
      break;
    case 'quiz-answer':
      answerQuiz(Number(el.dataset.index));
      break;
    case 'quiz-next':
      nextQuiz();
      break;
    case 'quiz-retry':
      startQuiz(el.dataset.deckId);
      break;

    default:
      break;
  }
}

/* ------------------------------------------------------------------ */
/* Olay dinleyicileri                                                  */
/* ------------------------------------------------------------------ */
document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  const actionEl = target.closest('[data-action]');
  const openMenus = Array.from(document.querySelectorAll('details.menu[open]'));

  if (!actionEl) {
    openMenus.forEach((menu) => {
      if (!menu.contains(target)) menu.removeAttribute('open');
    });
    return;
  }

  const action = actionEl.dataset.action;
  if (action === 'modal-backdrop') {
    if (target === actionEl) closeModal();
    return;
  }

  closeAllMenus();
  handleAction(action, actionEl);
});

document.addEventListener('input', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;

  if (target.id === 'searchInput') {
    ui.search = target.value;
    renderView();
    return;
  }

  if (target.id === 'bulkText') {
    updateBulkPreview();
    return;
  }

  const form = target.closest('form');
  if (form) clearFormError(form);
});

document.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;

  if (target.id === 'importFile') {
    handleImportFile(event);
    return;
  }
  if (target.id === 'deckFilter' || target.id === 'statusFilter') {
    if (target.id === 'deckFilter') ui.filters.deckId = target.value;
    else ui.filters.status = target.value;
    renderView();
    const next = document.getElementById(target.id);
    if (next) next.focus({ preventScroll: true });
  }
});

document.addEventListener('submit', (event) => {
  const form = event.target instanceof Element ? event.target.closest('form[data-form]') : null;
  if (!form) return;
  event.preventDefault();
  handleFormSubmit(form);
});

document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented) return;

  // Modal açıkken yalnızca modal kısayolları çalışır.
  if (modal) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key === 'Tab') trapModalFocus(event);
    return;
  }

  if (!session) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    closeSession();
    return;
  }

  if (session.type !== 'study') return;

  const active = document.activeElement;
  const onFlashcard = Boolean(active && active.id === 'flashcard');
  const onNeutral = !active || active === document.body || active === document.documentElement;
  const onFlipControl = Boolean(
    active && active.closest && active.closest('[data-action="flip"]') && !active.closest('[data-action="speak"]'),
  );

  if (event.code === 'Space' || event.key === ' ') {
    // Form alanı yoktur; ancak odak başka bir düğmedeyse (kapat, puanla vb.) tarayıcının
    // yerel düğme davranışını bozmamak için yalnızca kart/boşluk/çevir düğmesi odağında yakala.
    if (onFlashcard || onNeutral || onFlipControl) {
      event.preventDefault();
      if (!event.repeat) flipCard();
    }
    return;
  }

  if (event.key === 'Enter' && onFlashcard) {
    event.preventDefault();
    if (!event.repeat) flipCard();
    return;
  }

  if (session.flipped && ['1', '2', '3', '4'].includes(event.key)) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    if (event.repeat) return;
    handleRate(RATINGS[Number(event.key) - 1]);
  }
});

/* ------------------------------------------------------------------ */
/* Başlangıç                                                           */
/* ------------------------------------------------------------------ */
document.documentElement.lang = lang();
document.documentElement.dataset.theme = state.settings.theme;
renderShell();
renderView();

/* ------------------------------------------------------------------ */
/* PWA: service worker kaydı                                           */
/* ------------------------------------------------------------------ */
if ('serviceWorker' in navigator) {
  const registerServiceWorker = () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Kayıt başarısız olursa (ör. file:// veya desteklenmeyen tarayıcı) uygulama normal çalışır.
    });
  };
  if (document.readyState === 'complete') registerServiceWorker();
  else window.addEventListener('load', registerServiceWorker, { once: true });
}
