import { searchDictionary, getEntry, loadSearchIndex } from './dict.js';
import { STORAGE_KEY, uid, LIMITS } from './storage.js';
import { escapeHTML, showToast } from './ui.js';

const DECK_NAME = 'Oikeeta suomee';
const NOTES_KEY = 'lumo.dict.notes.v1';

function readNotes() {
  try {
    const raw = localStorage.getItem(NOTES_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function getNote(id) {
  const notes = readNotes();
  return typeof notes[id] === 'string' ? notes[id] : '';
}

export function saveNote(id, text) {
  const notes = readNotes();
  const value = String(text ?? '').trim();
  if (value) notes[id] = value;
  else delete notes[id];
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
    return true;
  } catch (err) {
    showToast('Not kaydedilemedi: ' + err.message, 'error');
    return false;
  }
}

let headwordMapPromise = null;

function getHeadwordMap() {
  if (!headwordMapPromise) {
    headwordMapPromise = loadSearchIndex()
      .then((index) => {
        const map = new Map();
        for (const item of index) {
          const key = String(item.h || '').trim().toLowerCase();
          if (key && !map.has(key)) map.set(key, item);
        }
        return map;
      })
      .catch(() => new Map());
  }
  return headwordMapPromise;
}

function highlightMatch(text, query) {
  const source = String(text ?? '');
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return escapeHTML(source);
  const classes = {
    a: '[aäåAÄÅ]',
    ä: '[aäåAÄÅ]',
    å: '[aäåAÄÅ]',
    o: '[oöOÖ]',
    ö: '[oöOÖ]',
  };
  let pattern = '';
  for (const ch of q) {
    pattern += classes[ch] || ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  let re;
  try {
    re = new RegExp(pattern, 'gi');
  } catch {
    return escapeHTML(source);
  }
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(source))) {
    if (!m[0].length) {
      re.lastIndex += 1;
      continue;
    }
    out += escapeHTML(source.slice(last, m.index));
    out += `<mark class="dict-mark">${escapeHTML(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  out += escapeHTML(source.slice(last));
  return out;
}

function renderLinkedText(text, currentEntry, headwordMap) {
  const source = String(text ?? '');
  if (!source) return '';
  const parts = source.split(/(\p{L}+)/u);
  let out = '';
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 0) {
      out += escapeHTML(part);
      continue;
    }
    const lower = part.toLowerCase();
    const hit = part.length >= 4 ? headwordMap.get(lower) : null;
    const isSelf =
      hit &&
      (hit.id === currentEntry.id ||
        lower === String(currentEntry.headword || '').trim().toLowerCase());
    if (hit && !isSelf) {
      out += `<button type="button" class="dict-xref" data-id="${escapeHTML(hit.id)}" data-letter="${escapeHTML(hit.l)}">${escapeHTML(part)}</button>`;
    } else {
      out += escapeHTML(part);
    }
  }
  return out;
}

function addCardToStorage(entry) {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) throw new Error('Uygulama durumu bulunamadı');
    const state = JSON.parse(raw);
    if (!state || typeof state !== 'object') throw new Error('Uygulama durumu okunamadı');
    if (!Array.isArray(state.decks)) state.decks = [];
    if (!Array.isArray(state.cards)) state.cards = [];
    // Mevcut kartlara dokunmadan yalnızca yeni kartı ekle (state.cards korunur).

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
    'bottom:84px',
    'z-index:990',
    'padding:10px 16px',
    'border-radius:999px',
    'border:1px solid rgba(255,255,255,0.28)',
    'background:#d9532f',
    'color:#ffffff',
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
    <style>
      #dictOverlay .dict-card { background: var(--surface, #fffdf8); color: var(--ink, #1f2a25); border: 1px solid var(--line-strong, rgba(31,42,37,0.2)); }
      #dictOverlay .dict-input { background: var(--surface-2, #ede8dc); color: var(--ink, #1f2a25); border: 1px solid var(--line-strong, rgba(31,42,37,0.2)); }
      #dictOverlay .dict-input::placeholder { color: var(--muted, #6f7b75); opacity: 1; }
      #dictOverlay .dict-item { background: var(--surface, #fffdf8); color: var(--ink, #1f2a25); border: 1px solid var(--line-strong, rgba(31,42,37,0.2)); }
      #dictOverlay .dict-item:hover { background: var(--surface-2, #ede8dc); }
      #dictOverlay .dict-item-sub { color: var(--ink-soft, #47554f); }
      #dictOverlay .dict-detail { border: 1px solid var(--line-strong, rgba(31,42,37,0.2)); background: var(--surface, #fffdf8); }
      #dictOverlay .dict-tag { background: var(--surface-2, #ede8dc); color: var(--ink-soft, #47554f); }
      #dictOverlay .dict-back { color: var(--accent, #c1452b); }
      #dictOverlay .dict-en { color: var(--ink-soft, #47554f); }
      #dictOverlay .dict-empty { color: var(--ink-soft, #47554f); }
      #dictOverlay .dict-xref { background: transparent; border: none; padding: 0; margin: 0; color: var(--accent, #c1452b); font: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; display: inline; }
      #dictOverlay .dict-note-label { display: block; font-size: 12px; font-weight: 700; margin-bottom: 4px; color: var(--ink-soft, #47554f); }
      #dictOverlay .dict-note-area { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 10px; font: inherit; font-size: 14px; resize: vertical; }
      #dictOverlay mark.dict-mark { background: #ffd75e; color: #1a1a1a; padding: 0 2px; border-radius: 3px; font-weight: inherit; }
    </style>
    <div class="dict-card" style="width:100%;max-width:560px;border-radius:16px;padding:16px;box-shadow:0 20px 50px rgba(0,0,0,0.3);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <strong style="font-size:16px;">Oikeeta suomee (5.777 madde)</strong>
        <button id="dictCloseBtn" type="button" style="border:none;background:transparent;color:inherit;font-size:20px;cursor:pointer;">✕</button>
      </div>
      <input id="dictSearchInput" class="dict-input" type="search" placeholder="Fince veya İngilizce ara (ör. ajaa, aasi, pause)..." autocomplete="off"
        style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;font-size:15px;margin-bottom:12px;">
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

  const showEntry = async (id, letter) => {
    const entry = await getEntry(id, letter);
    if (!entry) return;
    const headwordMap = await getHeadwordMap();
    const s0 = entry.senses?.[0] || {};
    const examples = (s0.examples || [])
      .map((ex) => `<li style="margin:4px 0;">${renderLinkedText(ex, entry, headwordMap)}</li>`)
      .join('');
    const tags = (entry.tags || [])
      .map((t) => `<span class="dict-tag" style="font-size:11px;padding:2px 6px;border-radius:6px;">${escapeHTML(t)}</span>`)
      .join(' ');

    resultsEl.innerHTML = `
      <div class="dict-detail" style="padding:12px;border-radius:12px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div>
            <h3 style="margin:0;font-size:18px;">${escapeHTML(entry.headword)}</h3>
            <div style="margin-top:4px;">${tags}</div>
          </div>
          <button id="dictAddDeckBtn" type="button" style="padding:8px 12px;border-radius:8px;border:none;background:var(--btn-accent-bg, #c84a2f);color:var(--btn-accent-ink, #fff8f4);font-weight:600;cursor:pointer;">+ Desteğe Ekle</button>
        </div>
        <p style="margin:10px 0 6px;">${renderLinkedText(s0.fi_explanation || '', entry, headwordMap)}</p>
        ${s0.en_translation ? `<div class="dict-en" style="font-size:13px;margin-bottom:8px;"><strong>EN:</strong> ${escapeHTML(s0.en_translation)}</div>` : ''}
        <div style="margin:10px 0 8px;">
          <label id="dictNoteLabel" class="dict-note-label" for="dictNoteInput">Kişisel Türkçe Notum</label>
          <textarea id="dictNoteInput" class="dict-input dict-note-area" rows="2" placeholder="Kendi Türkçe karşılığını veya notunu yaz...">${escapeHTML(getNote(entry.id))}</textarea>
          <div style="display:flex;align-items:center;gap:8px;margin-top:6px;">
            <button id="dictSaveNoteBtn" type="button" style="padding:8px 12px;border-radius:8px;border:none;background:var(--btn-accent-bg, #c84a2f);color:var(--btn-accent-ink, #fff8f4);font-weight:600;cursor:pointer;">Notu Kaydet</button>
            <span id="dictNoteStatus" class="dict-en" style="font-size:12px;"></span>
          </div>
        </div>
        ${examples ? `<ul style="margin:6px 0 0 18px;padding:0;font-size:13px;">${examples}</ul>` : ''}
        <button id="dictBackBtn" type="button" class="dict-back" style="margin-top:12px;border:none;background:transparent;cursor:pointer;padding:0;font-weight:600;">← Sonuçlara dön</button>
      </div>
    `;

    resultsEl.querySelector('#dictAddDeckBtn').addEventListener('click', () => addCardToStorage(entry));
    resultsEl.querySelector('#dictBackBtn').addEventListener('click', () => {
      input.dispatchEvent(new Event('input'));
    });

    const noteInput = resultsEl.querySelector('#dictNoteInput');
    const saveNoteBtn = resultsEl.querySelector('#dictSaveNoteBtn');
    const noteStatus = resultsEl.querySelector('#dictNoteStatus');
    if (noteInput && saveNoteBtn) {
      saveNoteBtn.addEventListener('click', () => {
        if (saveNote(entry.id, noteInput.value)) {
          showToast('Not kaydedildi.', 'success');
          if (noteStatus) noteStatus.textContent = 'Kaydedildi ✓';
        }
      });
    }
  };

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
        resultsEl.innerHTML = '<div class="dict-empty" style="padding:8px;">Sonuç bulunamadı.</div>';
        return;
      }
      resultsEl.innerHTML = hits
        .map(
          (item) => `
          <button type="button" class="dict-item" data-id="${escapeHTML(item.id)}" data-letter="${escapeHTML(item.l)}"
            style="text-align:left;padding:10px 12px;border-radius:10px;cursor:pointer;">
            <div style="font-weight:700;">${highlightMatch(item.h, q)}</div>
            <div class="dict-item-sub" style="font-size:13px;">${highlightMatch(item.en || '', q)}</div>
          </button>`
        )
        .join('');
    }, 120);
  });

  resultsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-id]');
    if (!btn) return;
    showEntry(btn.dataset.id, btn.dataset.letter);
  });
}

initDictUI();
