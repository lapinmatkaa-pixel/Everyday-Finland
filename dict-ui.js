import { searchDictionary, getEntry } from './dict.js';
import { STORAGE_KEY, uid, LIMITS } from './storage.js';
import { escapeHTML, showToast } from './ui.js';

const DECK_NAME = 'Oikeeta suomee';

function addCardToStorage(entry) {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) throw new Error('Uygulama durumu bulunamadı');
    const state = JSON.parse(raw);
    if (!Array.isArray(state.decks)) state.decks = [];
    if (!Array.isArray(state.cards)) state.cards = [];

    let deck = state.decks.find((d) => d.name === DECK_NAME);
    if (!deck) {
      deck = {
        id: uid('deck'),
        name: DECK_NAME,
        description: 'Oikeeta suomee – puhekielen sanakirja',
        color: 'blue',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      state.decks.unshift(deck);
    }

    const s0 = entry.senses?.[0] || {};
    const front = entry.headword.slice(0, LIMITS.front);
    const backParts = [
      s0.fi_explanation || '',
      s0.en_translation ? `[${s0.en_translation}]` : '',
    ].filter(Boolean);
    const back = backParts.join('\n\n').slice(0, LIMITS.back);
    const hint = (s0.examples?.[0] || '').slice(0, LIMITS.hint);

    const exists = state.cards.some(
      (c) => c.deckId === deck.id && c.front.toLowerCase() === front.toLowerCase()
    );
    if (exists) {
      showToast(`"${front}" zaten destede var.`, 'info');
      return;
    }

    state.cards.unshift({
      id: uid('card'),
      deckId: deck.id,
      front,
      back,
      hint,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      srs: { interval: 0, ease: 2.5, reps: 0, lapses: 0, dueAt: Date.now() },
    });
    deck.updatedAt = Date.now();

    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    showToast(`"${front}" "${DECK_NAME}" destesine eklendi.`);
  } catch (err) {
    showToast('Kart eklenemedi: ' + err.message, 'error');
  }
}

function initDictUI() {
  if (document.getElementById('dictFab')) return;

  const fab = document.createElement('button');
  fab.id = 'dictFab';
  fab.type = 'button';
  fab.textContent = '📖 Sözlük';
  fab.setAttribute('aria-label', 'Sözlükte ara');
  fab.style.cssText = [
    'position:fixed',
    'right:16px',
    'bottom:16px',
    'z-index:990',
    'padding:10px 16px',
    'border-radius:999px',
    'border:1px solid rgba(128,128,128,0.35)',
    'background:var(--surface, #1e293b)',
    'color:var(--text, #f8fafc)',
    'font:600 14px/1 system-ui,sans-serif',
    'box-shadow:0 6px 20px rgba(0,0,0,0.22)',
    'cursor:pointer',
  ].join(';');

  const overlay = document.createElement('div');
  overlay.id = 'dictOverlay';
  overlay.hidden = true;
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:1000',
    'background:rgba(0,0,0,0.55)',
    'display:flex',
    'align-items:flex-start',
    'justify-content:center',
    'padding:24px 12px',
    'overflow-y:auto',
  ].join(';');

  overlay.innerHTML = `
    <div style="width:100%;max-width:560px;background:var(--surface,#fff);color:var(--text,#0f172a);border-radius:16px;padding:16px;box-shadow:0 20px 50px rgba(0,0,0,0.3);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <strong style="font-size:16px;">Oikeeta suomee (5.777 madde)</strong>
        <button id="dictCloseBtn" type="button" style="border:none;background:transparent;color:inherit;font-size:20px;cursor:pointer;">✕</button>
      </div>
      <input id="dictSearchInput" type="search" placeholder="Fince veya İngilizce ara (ör. ajaa, aasi, pause)..." autocomplete="off"
        style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid rgba(128,128,128,0.4);background:transparent;color:inherit;font-size:15px;margin-bottom:12px;">
      <div id="dictResults" style="max-height:55vh;overflow-y:auto;display:flex;flex-direction:column;gap:8px;"></div>
    </div>
  `;

  document.body.appendChild(fab);
  document.body.appendChild(overlay);

  const input = overlay.querySelector('#dictSearchInput');
  const resultsEl = overlay.querySelector('#dictResults');
  const closeBtn = overlay.querySelector('#dictCloseBtn');

  const close = () => {
    overlay.hidden = true;
  };
  fab.addEventListener('click', () => {
    overlay.hidden = false;
    input.focus();
  });
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = input.value.trim();
      if (!q) {
        resultsEl.innerHTML = '';
        return;
      }
      const hits = await searchDictionary(q, 25);
      if (!hits.length) {
        resultsEl.innerHTML = '<div style="opacity:0.7;padding:8px;">Sonuç bulunamadı.</div>';
        return;
      }
      resultsEl.innerHTML = hits
        .map(
          (item) => `
          <button type="button" data-id="${escapeHTML(item.id)}" data-letter="${escapeHTML(item.l)}"
            style="text-align:left;padding:10px 12px;border-radius:10px;border:1px solid rgba(128,128,128,0.25);background:transparent;color:inherit;cursor:pointer;">
            <div style="font-weight:700;">${escapeHTML(item.h)}</div>
            <div style="font-size:13px;opacity:0.75;">${escapeHTML(item.en || '')}</div>
          </button>`
        )
        .join('');
    }, 120);
  });

  resultsEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-id]');
    if (!btn) return;
    const entry = await getEntry(btn.dataset.id, btn.dataset.letter);
    if (!entry) return;
    const s0 = entry.senses?.[0] || {};
    const examples = (s0.examples || []).map((ex) => `<li style="margin:4px 0;">${escapeHTML(ex)}</li>`).join('');
    const tags = (entry.tags || []).map((t) => `<span style="font-size:11px;padding:2px 6px;border-radius:6px;background:rgba(128,128,128,0.2);">${escapeHTML(t)}</span>`).join(' ');

    resultsEl.innerHTML = `
      <div style="padding:12px;border-radius:12px;border:1px solid rgba(128,128,128,0.3);">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div>
            <h3 style="margin:0;font-size:18px;">${escapeHTML(entry.headword)}</h3>
            <div style="margin-top:4px;">${tags}</div>
          </div>
          <button id="dictAddDeckBtn" type="button" style="padding:8px 12px;border-radius:8px;border:none;background:#2563eb;color:#fff;font-weight:600;cursor:pointer;">+ Desteğe Ekle</button>
        </div>
        <p style="margin:10px 0 6px;">${escapeHTML(s0.fi_explanation || '')}</p>
        ${s0.en_translation ? `<div style="font-size:13px;opacity:0.8;margin-bottom:8px;"><strong>EN:</strong> ${escapeHTML(s0.en_translation)}</div>` : ''}
        ${examples ? `<ul style="margin:6px 0 0 18px;padding:0;font-size:13px;opacity:0.9;">${examples}</ul>` : ''}
        <button id="dictBackBtn" type="button" style="margin-top:12px;border:none;background:transparent;color:#3b82f6;cursor:pointer;padding:0;">← Sonuçlara dön</button>
      </div>
    `;

    resultsEl.querySelector('#dictAddDeckBtn').addEventListener('click', () => addCardToStorage(entry));
    resultsEl.querySelector('#dictBackBtn').addEventListener('click', () => {
      input.dispatchEvent(new Event('input'));
    });
  });
}

initDictUI();
