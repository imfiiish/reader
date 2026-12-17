'use strict';

/* ------------------------------------------------------------------ */
/* Constants & tiny helpers                                            */
/* ------------------------------------------------------------------ */

const THEME_ORDER = ['paper', 'sepia', 'gray', 'night'];
const SETTINGS_KEY = 'reader.settings.v1';
const PROGRESS_KEY = 'reader.progress.v1';
const SORT_KEY = 'reader.sort.v1';

const DEFAULTS = {
  theme: 'paper',
  mode: 'paged',
  font: 'serif',
  size: 19,
  lineHeight: 1.7,
  width: 'medium',
  translate: true,
};

const WIDTHS = { narrow: 520, medium: 640, wide: 780 };

const FONT_STACKS = {
  serif:
    '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "Noto Serif SC", "SimSun", serif',
  sans: '"Inter", ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif',
  book: null,
};

const CONTENT_THEMES = {
  paper: {
    bg: '#f6f2ea',
    fg: '#2a2721',
    accent: '#a94f2b',
    line: 'rgba(42, 39, 33, 0.14)',
    code: 'rgba(42, 39, 33, 0.06)',
    dark: false,
  },
  sepia: {
    bg: '#f0e5cf',
    fg: '#43372a',
    accent: '#915528',
    line: 'rgba(67, 55, 42, 0.16)',
    code: 'rgba(67, 55, 42, 0.07)',
    dark: false,
  },
  gray: {
    bg: '#eceef0',
    fg: '#242c33',
    accent: '#376a8a',
    line: 'rgba(36, 44, 51, 0.14)',
    code: 'rgba(36, 44, 51, 0.06)',
    dark: false,
  },
  night: {
    bg: '#131518',
    fg: '#d6dae0',
    accent: '#dc9464',
    line: 'rgba(220, 228, 236, 0.14)',
    code: 'rgba(255, 255, 255, 0.06)',
    dark: true,
  },
};

const $ = (id) => document.getElementById(id);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const value = JSON.parse(raw);
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}

function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage may be unavailable */
  }
}

function debounce(fn, ms) {
  let timer = 0;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

function hueFor(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return hash % 360;
}

/* ------------------------------------------------------------------ */
/* DOM                                                                 */
/* ------------------------------------------------------------------ */

const els = {
  libraryView: $('library-view'),
  readerView: $('reader-view'),
  search: $('search'),
  sort: $('sort'),
  themeToggle: $('theme-toggle'),
  refresh: $('refresh'),
  grid: $('grid'),
  empty: $('empty'),
  libLoading: $('lib-loading'),
  bookCount: $('book-count'),
  footerCount: $('footer-count'),
  continueCard: $('continue-card'),
  continueCover: $('continue-cover'),
  continueTitle: $('continue-title'),
  continueMeta: $('continue-meta'),
  continueBar: $('continue-bar'),
  continuePercent: $('continue-percent'),

  back: $('back'),
  rBookTitle: $('r-book-title'),
  rChapterTitle: $('r-chapter-title'),
  tocToggle: $('toc-toggle'),
  themeCycle: $('theme-cycle'),
  settingsToggle: $('settings-toggle'),
  fullscreen: $('fullscreen'),
  rProgress: $('r-progress'),
  stage: $('stage'),
  content: $('content'),
  stageLoading: $('stage-loading'),
  loadingText: $('loading-text'),
  loadingRetry: $('loading-retry'),
  prev: $('prev'),
  next: $('next'),
  rPosition: $('r-position'),
  footProgress: $('foot-progress'),

  scrim: $('scrim'),
  tocDrawer: $('toc-drawer'),
  tocClose: $('toc-close'),
  tocFilter: $('toc-filter'),
  tocList: $('toc-list'),
  tocCount: $('toc-count'),
  settingsDrawer: $('settings-drawer'),
  settingsClose: $('settings-close'),
  themeOptions: $('theme-options'),
  modeOptions: $('mode-options'),
  fontOptions: $('font-options'),
  widthOptions: $('width-options'),
  translateOptions: $('translate-options'),
  sizeValue: $('size-value'),
  lineValue: $('line-value'),
  resetSettings: $('reset-settings'),
  shortcuts: $('shortcuts'),

  helpModal: $('help-modal'),
  helpClose: $('help-close'),
  toast: $('toast'),
  translatePop: $('translate-pop'),
  translateResult: $('translate-result'),
};

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

const state = {
  settings: { ...DEFAULTS },
  books: [],
  bookCache: new Map(),
  progress: {},
  sort: 'recent',
  view: 'library',
  book: null,
  chapter: 0,
  loadedChapter: -1,
  chapterTitle: '',
  pages: 1,
  page: 0,
  metrics: null,
  doc: null,
  spinePathMap: new Map(),
  spinePathMapLower: new Map(),
  loadToken: 0,
  openSeq: 0,
  openingId: null,
  layouting: false,
  drawer: null,
  activeTocKey: null,
  tocPositions: null,
  saveTimer: 0,
  reflowTimer: 0,
  toastTimer: 0,
  lastFocusId: null,
  retry: null,
  translateSeq: 0,
  translateTimer: 0,
  translateCache: new Map(),
};

function loadSettings() {
  const raw = loadJSON(SETTINGS_KEY, {});
  const settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (raw && raw[key] !== undefined) settings[key] = raw[key];
  }
  if (!CONTENT_THEMES[settings.theme]) settings.theme = DEFAULTS.theme;
  if (!['paged', 'scroll'].includes(settings.mode)) settings.mode = DEFAULTS.mode;
  if (!Object.prototype.hasOwnProperty.call(FONT_STACKS, settings.font)) settings.font = DEFAULTS.font;
  if (!WIDTHS[settings.width]) settings.width = DEFAULTS.width;
  settings.size = clamp(Math.round(Number(settings.size) || DEFAULTS.size), 14, 30);
  settings.lineHeight = clamp(Math.round((Number(settings.lineHeight) || DEFAULTS.lineHeight) * 10) / 10, 1.3, 2.4);
  if (typeof settings.translate !== 'boolean') settings.translate = DEFAULTS.translate;
  return settings;
}

/* ------------------------------------------------------------------ */
/* Theme & settings UI                                                 */
/* ------------------------------------------------------------------ */

function applyTheme() {
  document.body.dataset.theme = state.settings.theme;
  const isDark = state.settings.theme === 'night';
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  const icon = isDark ? '#i-sun' : '#i-moon';
  els.themeToggle.querySelector('use')?.setAttribute('href', icon);
  els.themeCycle.querySelector('use')?.setAttribute('href', icon);
}

function syncSettingsUI() {
  const s = state.settings;
  for (const button of els.themeOptions.querySelectorAll('[data-theme]')) {
    button.classList.toggle('active', button.dataset.theme === s.theme);
  }
  for (const button of els.modeOptions.querySelectorAll('[data-mode]')) {
    button.classList.toggle('active', button.dataset.mode === s.mode);
  }
  for (const button of els.fontOptions.querySelectorAll('[data-font]')) {
    button.classList.toggle('active', button.dataset.font === s.font);
  }
  for (const button of els.widthOptions.querySelectorAll('[data-width]')) {
    button.classList.toggle('active', button.dataset.width === s.width);
  }
  for (const button of els.translateOptions.querySelectorAll('[data-translate]')) {
    button.classList.toggle('active', (button.dataset.translate === 'on') === Boolean(s.translate));
  }
  els.sizeValue.textContent = String(s.size);
  els.lineValue.textContent = s.lineHeight.toFixed(1);
}

function setTheme(theme) {
  if (!CONTENT_THEMES[theme] || theme === state.settings.theme) return;
  state.settings.theme = theme;
  saveJSON(SETTINGS_KEY, state.settings);
  applyTheme();
  syncSettingsUI();
  reflowSoon();
}

function cycleTheme() {
  const index = THEME_ORDER.indexOf(state.settings.theme);
  setTheme(THEME_ORDER[(index + 1) % THEME_ORDER.length]);
}

function updateSetting(key, value) {
  if (key === 'translate' && !value) closeTranslatePop();
  state.settings[key] = value;
  saveJSON(SETTINGS_KEY, state.settings);
  applyTheme();
  syncSettingsUI();
  reflowSoon();
}

function reflowSoon() {
  clearTimeout(state.reflowTimer);
  state.reflowTimer = setTimeout(() => {
    if (state.doc) reflowPreservingRatio();
  }, 70);
}

/* ------------------------------------------------------------------ */
/* Library                                                             */
/* ------------------------------------------------------------------ */

function progressFor(bookId) {
  const entry = state.progress[bookId];
  if (!entry) return null;
  const book = state.books.find((item) => item.id === bookId);
  let percent = Number.isFinite(entry.percent) ? entry.percent : 0;
  if (!Number.isFinite(entry.percent) && book) {
    percent = (entry.chapter + (entry.ratio || 0)) / Math.max(1, book.chapterCount);
  }
  return { ...entry, percent: clamp(percent, 0, 1) };
}

function makeCover(book, className) {
  const cover = document.createElement('div');
  cover.className = className;
  const fallback = document.createElement('div');
  fallback.className = 'cover-fallback';
  fallback.style.setProperty('--hue', hueFor(book.id));
  const title = document.createElement('span');
  title.textContent = book.title;
  const author = document.createElement('em');
  author.textContent = book.author || 'Unknown';
  fallback.append(title, author);
  cover.append(fallback);

  if (book.cover) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = book.cover;
    img.addEventListener('error', () => img.remove(), { once: true });
    cover.append(img);
  }
  return cover;
}

function makeBookCard(book, index) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'book';
  card.dataset.id = book.id;
  card.style.setProperty('--i', String(Math.min(index, 24)));
  card.title = book.author ? `${book.title} — ${book.author}` : book.title;
  card.setAttribute('aria-label', `Open ${book.title}`);

  const cover = makeCover(book, 'cover');
  const progress = progressFor(book.id);
  if (progress && progress.percent > 0.002) {
    const bar = document.createElement('div');
    bar.className = 'cover-progress';
    const fill = document.createElement('i');
    fill.style.width = `${(progress.percent * 100).toFixed(1)}%`;
    bar.append(fill);
    cover.append(bar);
  }
  if (progress && progress.percent >= 0.985) {
    const badge = document.createElement('span');
    badge.className = 'cover-finish';
    badge.innerHTML = '<svg><use href="#i-check"/></svg>Read';
    cover.append(badge);
  }

  const meta = document.createElement('div');
  meta.className = 'book-meta';
  const title = document.createElement('h3');
  title.textContent = book.title;
  const author = document.createElement('p');
  author.textContent = book.author || 'Unknown author';
  meta.append(title, author);

  card.append(cover, meta);
  card.addEventListener('click', () => {
    state.lastFocusId = book.id;
    openBookRoute(book.id);
  });
  return card;
}

function visibleBooks() {
  const query = els.search.value.trim().toLowerCase();
  let books = state.books;
  if (query) {
    books = books.filter((book) => {
      const haystack = `${book.title} ${book.author || ''}`.toLowerCase();
      return haystack.includes(query);
    });
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const sorted = [...books];
  if (state.sort === 'title') {
    sorted.sort((a, b) => collator.compare(a.title, b.title));
  } else if (state.sort === 'author') {
    sorted.sort((a, b) => collator.compare(a.author || 'zzz', b.author || 'zzz') || collator.compare(a.title, b.title));
  } else {
    sorted.sort((a, b) => {
      const pa = state.progress[a.id]?.updated || 0;
      const pb = state.progress[b.id]?.updated || 0;
      if (pa !== pb) return pb - pa;
      if ((a.modified || 0) !== (b.modified || 0)) return (b.modified || 0) - (a.modified || 0);
      return collator.compare(a.title, b.title);
    });
  }
  return sorted;
}

function renderLibrary() {
  els.grid.replaceChildren();
  const books = visibleBooks();
  const fragment = document.createDocumentFragment();
  books.forEach((book, index) => fragment.append(makeBookCard(book, index)));
  els.grid.append(fragment);

  els.libLoading.hidden = true;
  els.empty.hidden = books.length > 0;
  els.grid.hidden = books.length === 0;
  els.bookCount.textContent = `${state.books.length} book${state.books.length === 1 ? '' : 's'}`;
  els.footerCount.textContent = `${state.books.length} volume${state.books.length === 1 ? '' : 's'}`;
  renderContinueCard();
}

function renderContinueCard() {
  let latest = null;
  for (const [id, entry] of Object.entries(state.progress)) {
    if (!state.books.some((book) => book.id === id)) continue;
    if (!latest || (entry.updated || 0) > (latest.updated || 0)) latest = { id, ...entry };
  }
  if (!latest) {
    els.continueCard.hidden = true;
    return;
  }
  const book = state.books.find((item) => item.id === latest.id);
  if (!book) {
    els.continueCard.hidden = true;
    return;
  }
  const progress = progressFor(book.id);
  els.continueCard.hidden = false;
  els.continueCover.replaceChildren(makeCover(book, 'cover'));
  els.continueTitle.textContent = book.title;
  const percent = Math.round((progress?.percent || 0) * 100);
  els.continueMeta.textContent = `${book.author || 'Unknown author'} · ${percent}% read`;
  els.continueBar.style.width = `${percent}%`;
  els.continuePercent.textContent = `${percent}%`;
  els.continueCard.onclick = () => openBookRoute(book.id);
}

function openBookRoute(id) {
  const hash = `#/book/${encodeURIComponent(id)}`;
  if (location.hash === hash) {
    route();
  } else {
    location.hash = hash;
  }
}

function mergeProgress(serverProgress) {
  const local = loadJSON(PROGRESS_KEY, {});
  const merged = { ...(serverProgress || {}) };
  for (const [id, entry] of Object.entries(local || {})) {
    if (!entry || typeof entry !== 'object') continue;
    const current = merged[id];
    if (!current || (entry.updated || 0) > (current.updated || 0)) merged[id] = entry;
  }
  state.progress = merged;
  saveJSON(PROGRESS_KEY, merged);
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

async function route() {
  const match = /^#\/book\/([^/?#]+)/.exec(location.hash);
  if (match) {
    const id = safeDecode(match[1]);
    await openBook(id);
  } else {
    closeReader();
  }
}

function showLibrary() {
  state.view = 'library';
  els.libraryView.hidden = false;
  els.readerView.hidden = true;
  document.body.classList.remove('reading');
  document.title = 'Reader';
  renderLibrary();
}

async function openBook(id) {
  if (!id) return;
  if (state.view === 'reader' && state.book?.id === id) return;
  if (state.openingId === id) return;
  state.openingId = id;
  const seq = ++state.openSeq;
  if (state.book) flushSave();

  state.view = 'reader';
  state.book = null;
  state.doc = null;
  state.loadedChapter = -1;
  state.loadToken += 1;
  state.chapter = 0;
  state.chapterTitle = '';
  closeDrawers();
  closeHelp();
  closeTranslatePop();
  els.libraryView.hidden = true;
  els.readerView.hidden = false;
  document.body.classList.add('reading');
  els.rBookTitle.textContent = 'Opening book…';
  els.rChapterTitle.textContent = '—';
  els.rProgress.style.width = '0%';
  els.footProgress.style.width = '0%';
  els.rPosition.textContent = '—';
  els.stageLoading.hidden = false;
  els.stageLoading.querySelector('.spinner').style.display = '';
  els.loadingRetry.hidden = true;
  showLoading('Preparing the book…');
  els.back.focus({ preventScroll: true });

  try {
    const book = await getBook(id);
    if (seq !== state.openSeq || state.view !== 'reader') return;
    state.book = book;
    state.spinePathMap = new Map();
    state.spinePathMapLower = new Map();
    for (const item of book.spine) {
      try {
        const pathname = safeDecode(new URL(item.url, location.origin).pathname);
        state.spinePathMap.set(pathname, item.index);
        if (!state.spinePathMapLower.has(pathname.toLowerCase())) {
          state.spinePathMapLower.set(pathname.toLowerCase(), item.index);
        }
      } catch {
        /* ignore malformed urls */
      }
    }
    els.rBookTitle.textContent = book.title;
    els.rChapterTitle.textContent = book.spine[0]?.label || '—';
    document.title = `${book.title} — Reader`;
    renderToc();
    syncSettingsUI();

    showLoading('Unpacking the book… this only happens once');
    await prepareBook(id);
    if (seq !== state.openSeq || state.view !== 'reader') return;

    const saved = progressFor(id);
    const index = saved ? clamp(saved.chapter, 0, book.spine.length - 1) : 0;
    await openChapter(index, saved ? { ratio: saved.ratio } : { page: 'first' });
  } catch (error) {
    console.error(error);
    if (seq !== state.openSeq) return;
    state.book = null;
    showError(error.message || 'Could not open this book.');
    state.retry = () => {
      state.openingId = null;
      openBook(id);
    };
  } finally {
    if (state.openingId === id) state.openingId = null;
  }
}

async function getBook(id) {
  if (state.bookCache.has(id)) return state.bookCache.get(id);
  const data = await api(`/api/books/${encodeURIComponent(id)}`);
  state.bookCache.set(id, data.book);
  return data.book;
}

async function prepareBook(id) {
  let delay = 180;
  for (let attempt = 0; attempt < 900; attempt += 1) {
    if (state.view !== 'reader') return;
    const response = await fetch(`/api/books/${encodeURIComponent(id)}/prepare`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Could not unpack this book.');
    if (payload.ready) return;
    if (typeof payload.status === 'string' && payload.status.startsWith('error')) {
      throw new Error(payload.status.replace(/^error:\s*/, ''));
    }
    await sleep(delay);
    delay = Math.min(900, delay + 80);
  }
  throw new Error('The book is taking too long to unpack.');
}

function closeReader() {
  if (state.view !== 'reader') return;
  flushSave();
  state.view = 'library';
  state.openSeq += 1;
  state.loadToken += 1;
  state.book = null;
  state.doc = null;
  state.loadedChapter = -1;
  closeDrawers();
  closeHelp();
  closeTranslatePop();
  clearTimeout(state.saveTimer);
  clearTimeout(state.reflowTimer);
  clearTimeout(state.toastTimer);
  els.stageLoading.hidden = true;
  els.rChapterTitle.textContent = '—';
  els.rBookTitle.textContent = '';
  const focusId = state.lastFocusId;
  state.lastFocusId = null;
  showLibrary();
  if (focusId) {
    const target = els.grid.querySelector(`.book[data-id="${CSS.escape(focusId)}"]`);
    if (target) target.focus({ preventScroll: true });
  }
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

async function api(path, options) {
  const response = await fetch(path, { headers: { Accept: 'application/json' }, ...options });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload;
}

/* ------------------------------------------------------------------ */
/* Reader: chapter loading                                             */
/* ------------------------------------------------------------------ */

function showLoading(text) {
  els.stageLoading.hidden = false;
  els.stageLoading.querySelector('.spinner').style.display = '';
  els.loadingRetry.hidden = true;
  if (text) els.loadingText.textContent = text;
}

function hideLoading() {
  els.stageLoading.hidden = true;
}

function showError(message) {
  els.stageLoading.hidden = false;
  els.stageLoading.querySelector('.spinner').style.display = 'none';
  els.loadingText.textContent = message;
  els.loadingRetry.hidden = false;
}

function setFrame(url) {
  return new Promise((resolve, reject) => {
    const iframe = els.content;
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      iframe.removeEventListener('load', onLoad);
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const onLoad = () => finish();
    const timer = setTimeout(() => finish(new Error('The chapter took too long to load.')), 25000);
    iframe.addEventListener('load', onLoad);
    // Replace instead of assigning src so chapter loads do not pile up in the
    // browser's back/forward history.
    try {
      if (iframe.contentWindow) iframe.contentWindow.location.replace(url);
      else iframe.src = url;
    } catch {
      iframe.src = url;
    }
  });
}

async function openChapter(index, position = {}) {
  const book = state.book;
  if (!book) return;
  const spineIndex = clamp(index, 0, book.spine.length - 1);
  closeTranslatePop();
  if (state.doc) flushSave();

  // Jumping inside the chapter that is already displayed: no reload needed.
  if (state.doc && state.loadedChapter === spineIndex) {
    state.chapter = spineIndex;
    state.chapterTitle = deriveChapterTitle(state.doc, spineIndex);
    updateChapterChrome();
    relayout();
    state.layouting = true;
    applyPosition(position);
    state.activeTocKey = null;
    buildTocPositions();
    requestAnimationFrame(() => {
      state.layouting = false;
    });
    hideLoading();
    updateUI();
    scheduleSave();
    return;
  }

  const token = ++state.loadToken;
  state.chapter = spineIndex;
  state.chapterTitle = book.spine[spineIndex]?.label || `Section ${spineIndex + 1}`;
  state.pages = 1;
  state.page = 0;
  state.doc = null;
  state.tocPositions = null;
  state.activeTocKey = null;
  updateChapterChrome();

  const loaderTimer = setTimeout(() => {
    if (token === state.loadToken) showLoading('Opening chapter…');
  }, 160);

  try {
    await setFrame(book.spine[spineIndex].url);
    if (token !== state.loadToken) return;
    const doc = els.content.contentDocument;
    if (!doc || !doc.body) throw new Error('This chapter could not be displayed.');
    state.doc = doc;
    bindContent(doc);
    relayout();
    await settle(doc);
    if (token !== state.loadToken) return;
    relayout();
    state.layouting = true;
    applyPosition(position);
    state.activeTocKey = null;
    buildTocPositions();
    requestAnimationFrame(() => {
      state.layouting = false;
    });
    state.chapterTitle = deriveChapterTitle(doc, spineIndex);
    state.loadedChapter = spineIndex;
    updateChapterChrome();
    hideLoading();
    updateUI();
    scheduleSave();
    prefetchNext(spineIndex);
  } catch (error) {
    if (token !== state.loadToken) return;
    console.error(error);
    state.loadedChapter = -1;
    showError(error.message || 'Could not open this chapter.');
    state.retry = () => {
      hideLoading();
      openChapter(spineIndex, position);
    };
  } finally {
    clearTimeout(loaderTimer);
  }
}

async function settle(doc) {
  const waits = [];
  try {
    if (doc.fonts?.ready) waits.push(doc.fonts.ready.catch(() => {}));
  } catch {
    /* ignore */
  }
  for (const img of doc.images) {
    if (!img.complete) {
      waits.push(
        new Promise((resolve) => {
          img.addEventListener('load', resolve, { once: true });
          img.addEventListener('error', resolve, { once: true });
        }),
      );
    }
  }
  if (!waits.length) return;
  await Promise.race([Promise.all(waits), sleep(1800)]);
}

const prefetched = new Set();
function prefetchNext(spineIndex) {
  const book = state.book;
  if (!book) return;
  for (const offset of [1, 2]) {
    const target = book.spine[spineIndex + offset];
    if (!target || prefetched.has(target.url)) continue;
    prefetched.add(target.url);
    setTimeout(() => {
      fetch(target.url, { credentials: 'same-origin' }).catch(() => {});
    }, 700 + offset * 400);
  }
}

function deriveChapterTitle(doc, index) {
  const base = state.book?.spine[index]?.label || '';
  if (base && !/^section\s+\d+$/i.test(base)) return base;
  let text = '';
  try {
    const heading = doc.querySelector('h1, h2, h3, h4');
    text = (heading?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) {
      const documentTitle = (doc.title || '').replace(/\s+/g, ' ').trim();
      const bookTitle = (state.book?.title || '').replace(/\s+/g, ' ').trim();
      if (
        documentTitle &&
        documentTitle.length <= 120 &&
        documentTitle.toLowerCase() !== bookTitle.toLowerCase() &&
        !/^(unknown|untitled|document|no title)$/i.test(documentTitle)
      ) {
        text = documentTitle;
      }
    }
  } catch {
    text = '';
  }
  if (text && text.length <= 140) return text;
  return base || `Section ${index + 1}`;
}

function updateChapterChrome() {
  const title = state.chapterTitle || '—';
  els.rChapterTitle.textContent = title;
  els.rChapterTitle.title = title;
  if (state.book) document.title = `${title} · ${state.book.title} — Reader`;
}

/* ------------------------------------------------------------------ */
/* Reader: layout & pagination                                         */
/* ------------------------------------------------------------------ */

function measure() {
  const W = Math.max(300, els.stage.clientWidth || window.innerWidth);
  const H = Math.max(260, els.stage.clientHeight || window.innerHeight - 118);
  const width = WIDTHS[state.settings.width] || WIDTHS.medium;
  const isPaged = state.settings.mode === 'paged';
  let contentWidth = Math.min(width, W - (W > 720 ? 96 : 32));
  let padX = 0;
  let padY;
  if (isPaged) {
    padX = Math.max(14, (W - contentWidth) / 2);
    padY = Math.max(18, Math.min(56, Math.round(H * 0.055)));
  } else {
    padX = Math.max(12, Math.min(48, Math.round((W - contentWidth) / 2)));
    padY = Math.max(20, Math.min(48, Math.round(H * 0.05)));
    if (W < 520) {
      contentWidth = Math.max(240, W - 40);
      padX = 20;
    }
  }
  return { W, H, contentWidth, padX, padY, isPaged };
}

function setImportant(style, prop, value) {
  if (value == null) style.removeProperty(prop);
  else style.setProperty(prop, value, 'important');
}

function applyInlineStyles(doc, m) {
  const html = doc.documentElement;
  const body = doc.body;
  const theme = CONTENT_THEMES[state.settings.theme] || CONTENT_THEMES.paper;
  const fontStack = FONT_STACKS[state.settings.font];

  setImportant(html.style, 'background-color', theme.bg);
  setImportant(html.style, 'height', m.isPaged ? `${m.H}px` : 'auto');
  setImportant(html.style, 'overflow-x', m.isPaged ? 'auto' : 'hidden');
  setImportant(html.style, 'overflow-y', m.isPaged ? 'hidden' : 'auto');

  setImportant(body.style, 'background-color', theme.bg);
  setImportant(body.style, 'color', theme.fg);
  setImportant(body.style, 'font-size', `${state.settings.size}px`);
  setImportant(body.style, 'line-height', String(state.settings.lineHeight));
  if (fontStack) setImportant(body.style, 'font-family', fontStack);
  else body.style.removeProperty('font-family');

  if (m.isPaged) {
    setImportant(body.style, 'width', '100%');
    setImportant(body.style, 'height', `${m.H}px`);
    setImportant(body.style, 'max-width', 'none');
    setImportant(body.style, 'margin', '0');
    setImportant(body.style, 'padding', `${m.padY}px ${m.padX}px`);
    setImportant(body.style, 'box-sizing', 'border-box');
    setImportant(body.style, 'column-width', `${m.W - 2 * m.padX}px`);
    setImportant(body.style, 'column-gap', `${2 * m.padX}px`);
    setImportant(body.style, 'column-fill', 'auto');
    setImportant(body.style, 'overflow', 'visible');
  } else {
    setImportant(body.style, 'width', 'auto');
    setImportant(body.style, 'height', 'auto');
    setImportant(body.style, 'max-width', `${m.contentWidth}px`);
    setImportant(body.style, 'margin', '0 auto');
    setImportant(body.style, 'padding', `${m.padY}px ${m.padX}px ${m.padY + 40}px`);
    setImportant(body.style, 'box-sizing', 'content-box');
    setImportant(body.style, 'column-width', 'auto');
    setImportant(body.style, 'column-gap', 'normal');
    setImportant(body.style, 'column-fill', 'balance');
    setImportant(body.style, 'overflow', 'visible');
  }
}

function injectContentCSS(doc, m) {
  const theme = CONTENT_THEMES[state.settings.theme] || CONTENT_THEMES.paper;
  const fontStack = FONT_STACKS[state.settings.font];
  const previous = doc.getElementById('reader-style');
  if (previous) previous.remove();

  const style = doc.createElement('style');
  style.id = 'reader-style';
  style.textContent = `
    html { -webkit-text-size-adjust: 100%; scroll-behavior: auto !important; }
    html, body { scrollbar-width: none; -ms-overflow-style: none; }
    ::-webkit-scrollbar { width: 0 !important; height: 0 !important; display: none !important; }
    body { background-color: ${theme.bg} !important; color: ${theme.fg} !important; }
    body p, body div, body span, body li, body dd, body dt, body td, body th,
    body section, body article, body blockquote, body figcaption, body h1, body h2,
    body h3, body h4, body h5, body h6 { color: inherit !important; }
    body p, body div, body section, body article, body blockquote, body li, body td, body th { background-color: transparent !important; }
    body mark { background-color: ${theme.code} !important; color: inherit !important; }
    body a { color: ${theme.accent} !important; text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 0.16em; }
    body hr { border: 0; border-top: 1px solid ${theme.line} !important; margin: 1.8em auto; }
    body table { border-color: ${theme.line} !important; max-width: 100% !important; }
    body td, body th { border-color: ${theme.line} !important; }
    body img, body video, body canvas { max-width: 100% !important; height: auto !important; }
    ${m.isPaged ? `body img, body svg { max-height: ${Math.max(160, m.H - 2 * m.padY - 12)}px !important; object-fit: contain; }` : ''}
    body h1, body h2, body h3, body h4, body h5, body h6 { line-height: 1.28 !important; }
    body pre, body code, body kbd, body samp, body tt {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace !important;
    }
    body code, body kbd, body samp { background-color: ${theme.code} !important; border-radius: 3px; padding: 0.05em 0.28em; }
    body pre { background-color: ${theme.code} !important; padding: 0.9em 1.1em !important; border-radius: 7px; overflow-x: auto; white-space: pre-wrap; overflow-wrap: break-word; }
    body pre code { background-color: transparent !important; padding: 0; }
    body ::selection { background: ${theme.accent}33; color: inherit; }
    ${fontStack ? `body *:not(code):not(pre):not(kbd):not(samp):not(tt) { font-family: ${fontStack} !important; }` : ''}
    ${
      theme.dark
        ? `body *:not(img):not(svg):not(video):not(canvas) { background-color: transparent !important; }
           body { background-color: ${theme.bg} !important; }`
        : ''
    }
    ${m.isPaged ? `body * { break-inside: auto; } body img, body svg, body figure, body pre, body table { break-inside: avoid; } body h1, body h2, body h3 { break-after: avoid; } body p { orphans: 2; widows: 2; }` : ''}
  `;
  const head = doc.head || doc.documentElement.insertBefore(doc.createElement('head'), doc.body);
  head.append(style);
}

function computePages(doc, m) {
  const scroller = doc.scrollingElement || doc.documentElement;
  const width = Math.max(scroller.scrollWidth || 0, doc.body.scrollWidth || 0);
  return Math.max(1, Math.ceil((width - 1) / m.W));
}

function relayout() {
  const doc = state.doc;
  if (!doc) return;
  const m = measure();
  state.metrics = m;
  applyInlineStyles(doc, m);
  injectContentCSS(doc, m);
  state.pages = m.isPaged ? computePages(doc, m) : 1;
  state.page = state.page < state.pages ? state.page : Math.max(0, state.pages - 1);
}

function scrollElement() {
  const doc = state.doc;
  return doc ? doc.scrollingElement || doc.documentElement : null;
}

function getRatio() {
  const doc = state.doc;
  if (!doc) return 0;
  if (state.settings.mode === 'paged') {
    return state.pages > 1 ? clamp(state.page / (state.pages - 1), 0, 1) : 0;
  }
  const el = scrollElement();
  if (!el) return 0;
  const max = el.scrollHeight - el.clientHeight;
  return max > 4 ? clamp(el.scrollTop / max, 0, 1) : 0;
}

function setPage(page) {
  const doc = state.doc;
  const m = state.metrics;
  if (!doc || !m) return;
  const target = clamp(page, 0, state.pages - 1);
  closeTranslatePop();
  state.page = target;
  const x = target * m.W;
  try {
    doc.defaultView.scrollTo(x, 0);
  } catch {
    doc.documentElement.scrollLeft = x;
  }
  if (Math.abs((doc.defaultView.scrollX || 0) - x) > 2) {
    doc.documentElement.scrollLeft = x;
  }
  updateUI();
  scheduleSave();
}

function applyRatio(ratio) {
  if (state.settings.mode === 'paged') {
    setPage(Math.round(clamp(ratio, 0, 1) * (state.pages - 1)));
    return;
  }
  const el = scrollElement();
  if (!el) return;
  const max = Math.max(0, el.scrollHeight - el.clientHeight);
  const top = clamp(ratio, 0, 1) * max;
  el.scrollTop = top;
  updateUI();
  scheduleSave();
}

function applyPosition(position) {
  if (!position) {
    if (state.settings.mode === 'paged') setPage(0);
    else applyRatio(0);
    return;
  }
  if (position.anchor && jumpToAnchor(position.anchor)) return;
  if (state.settings.mode === 'paged') {
    if (position.page === 'last') setPage(state.pages - 1);
    else if (position.page === 'first') setPage(0);
    else if (Number.isFinite(position.ratio)) setPage(Math.round(position.ratio * (state.pages - 1)));
    else setPage(0);
  } else if (position.page === 'last') {
    applyRatio(1);
  } else if (Number.isFinite(position.ratio)) {
    applyRatio(position.ratio);
  } else {
    applyRatio(0);
  }
}

function jumpToAnchor(anchor) {
  const doc = state.doc;
  if (!doc || !anchor || !state.metrics) return false;
  const target = anchorElement(doc, anchor);
  if (!target) return false;
  const m = state.metrics;
  if (m.isPaged) {
    const scroller = scrollElement();
    const rect = target.getBoundingClientRect();
    const left = rect.left + (scroller?.scrollLeft || 0);
    setPage(Math.floor((left - 1) / m.W));
  } else {
    const scroller = scrollElement();
    const top = target.getBoundingClientRect().top + (scroller?.scrollTop || 0);
    if (scroller) scroller.scrollTop = Math.max(0, top - 18);
    else doc.defaultView.scrollTo(0, Math.max(0, top - 18));
    updateUI();
    scheduleSave();
  }
  return true;
}

function reflowPreservingRatio() {
  if (!state.doc) return;
  const ratio = getRatio();
  state.layouting = true;
  relayout();
  applyRatio(ratio);
  state.activeTocKey = null;
  buildTocPositions();
  requestAnimationFrame(() => {
    state.layouting = false;
    updateUI();
  });
}

/* ------------------------------------------------------------------ */
/* Reader: navigation & chrome                                         */
/* ------------------------------------------------------------------ */

function nextChapter(position = { page: 'first' }) {
  const book = state.book;
  if (!book) return;
  if (state.chapter < book.spine.length - 1) openChapter(state.chapter + 1, position);
  else toast('You have reached the end of the book.');
}

function prevChapter(position = { page: 'last' }) {
  if (state.chapter > 0) openChapter(state.chapter - 1, position);
  else toast('This is the beginning of the book.');
}

function nextScreen() {
  if (!state.doc) return;
  if (state.settings.mode === 'paged') {
    if (state.page < state.pages - 1) setPage(state.page + 1);
    else nextChapter();
    return;
  }
  const el = scrollElement();
  if (!el) return;
  const max = el.scrollHeight - el.clientHeight;
  if (el.scrollTop >= max - 4) {
    nextChapter();
    return;
  }
  try {
    el.scrollTo({ top: Math.min(max, el.scrollTop + els.stage.clientHeight * 0.86), behavior: 'smooth' });
  } catch {
    el.scrollTop += els.stage.clientHeight * 0.86;
  }
}

function prevScreen() {
  if (!state.doc) return;
  if (state.settings.mode === 'paged') {
    if (state.page > 0) setPage(state.page - 1);
    else prevChapter();
    return;
  }
  const el = scrollElement();
  if (!el) return;
  if (el.scrollTop <= 4) {
    prevChapter();
    return;
  }
  try {
    el.scrollTo({ top: Math.max(0, el.scrollTop - els.stage.clientHeight * 0.86), behavior: 'smooth' });
  } catch {
    el.scrollTop = Math.max(0, el.scrollTop - els.stage.clientHeight * 0.86);
  }
}

function overallProgress() {
  const book = state.book;
  if (!book || !book.spine.length) return 0;
  let total = 0;
  let before = 0;
  let current = 0;
  for (let i = 0; i < book.spine.length; i += 1) {
    const weight = Number(book.spine[i].size) > 0 ? Number(book.spine[i].size) : 1;
    total += weight;
    if (i < state.chapter) before += weight;
    if (i === state.chapter) current = weight;
  }
  if (!total) return 0;
  return clamp((before + getRatio() * (current || 1)) / total, 0, 1);
}

function updateUI() {
  const book = state.book;
  if (!book) return;
  const ratio = getRatio();
  const overall = overallProgress();
  const percent = Math.round(overall * 100);
  els.rProgress.style.width = `${(overall * 100).toFixed(2)}%`;
  els.footProgress.style.width = `${(overall * 100).toFixed(2)}%`;

  if (state.settings.mode === 'paged') {
    els.rPosition.textContent = `Page ${state.page + 1} of ${state.pages} · ${percent}% of book`;
  } else {
    els.rPosition.textContent = `${percent}% of book · ${state.chapterTitle}`;
  }

  const atStart = state.chapter === 0 && ratio <= 0.001;
  const atEnd = state.chapter === book.spine.length - 1 && ratio >= 0.999;
  els.prev.disabled = atStart;
  els.next.disabled = atEnd;
  els.prev.setAttribute('aria-label', state.settings.mode === 'paged' ? 'Previous page' : 'Previous chapter');
  els.next.setAttribute('aria-label', state.settings.mode === 'paged' ? 'Next page' : 'Next chapter');
  updateActiveToc();
}

/* ------------------------------------------------------------------ */
/* Reader: table of contents                                           */
/* ------------------------------------------------------------------ */

function renderToc(filterText = '') {
  const book = state.book;
  if (!book) return;
  const query = String(filterText || '').trim().toLowerCase();
  const entries = book.toc.filter((entry) => !query || entry.label.toLowerCase().includes(query));
  els.tocList.replaceChildren();
  els.tocCount.textContent = query
    ? `${entries.length} of ${book.toc.length} entries`
    : `${book.toc.length} entries · ${book.spine.length} sections`;

  if (!entries.length) {
    const empty = document.createElement('p');
    empty.className = 'toc-empty';
    empty.textContent = query ? 'No chapters match that filter.' : 'This book has no table of contents.';
    els.tocList.append(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const entry of entries) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'toc-item';
    item.dataset.spine = String(entry.spineIndex);
    item.dataset.anchor = entry.anchor || '';
    item.style.paddingLeft = `${12 + Math.min(entry.depth, 4) * 14}px`;
    item.textContent = entry.label;
    item.addEventListener('click', () => {
      closeDrawers();
      openChapter(entry.spineIndex, entry.anchor ? { anchor: entry.anchor } : { page: 'first' });
    });
    fragment.append(item);
  }
  els.tocList.append(fragment);
  state.activeTocKey = null;
  updateActiveToc();
  if (state.drawer === 'toc') requestAnimationFrame(scrollActiveTocIntoView);
}

function anchorElement(doc, anchor) {
  if (!doc || !anchor) return null;
  const candidates = [anchor];
  try {
    const decoded = decodeURIComponent(anchor);
    if (decoded !== anchor) candidates.push(decoded);
  } catch {
    /* keep the raw anchor */
  }
  for (const id of candidates) {
    try {
      const found = doc.getElementById(id) || doc.getElementsByName(id)[0];
      if (found) return found;
    } catch {
      /* ignore invalid ids */
    }
  }
  return null;
}

function buildTocPositions() {
  const book = state.book;
  const doc = state.doc;
  const m = state.metrics;
  state.tocPositions = [];
  state.activeTocKey = null;
  if (!book || !doc || !m) return;
  const entries = book.toc.filter((entry) => entry.spineIndex === state.chapter).slice(0, 500);
  if (!entries.length) return;
  const scroller = scrollElement();
  const base = m.isPaged ? scroller?.scrollLeft || 0 : scroller?.scrollTop || 0;
  for (const entry of entries) {
    let position = 0;
    if (entry.anchor) {
      const element = anchorElement(doc, entry.anchor);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      position = m.isPaged ? rect.left + base : rect.top + base;
    }
    state.tocPositions.push({ anchor: entry.anchor || '', position, key: `${state.chapter}|${entry.anchor || ''}` });
  }
  state.tocPositions.sort((a, b) => a.position - b.position);
}

function activeTocKey() {
  const positions = state.tocPositions;
  if (!positions || !positions.length) {
    const first = state.book?.toc.find((entry) => entry.spineIndex === state.chapter);
    return first ? `${state.chapter}|${first.anchor || ''}` : '';
  }
  const m = state.metrics;
  let chosen = positions[0];
  if (m?.isPaged) {
    for (const entry of positions) {
      if (Math.floor((entry.position + 1) / m.W) <= state.page) chosen = entry;
      else break;
    }
  } else {
    const scroller = scrollElement();
    const top = (scroller?.scrollTop || 0) + Math.min(120, (m?.H || 600) * 0.18);
    for (const entry of positions) {
      if (entry.position <= top) chosen = entry;
      else break;
    }
  }
  return chosen.key;
}

function updateActiveToc() {
  const key = activeTocKey();
  if (state.activeTocKey === key) return;
  state.activeTocKey = key;
  if (els.tocList.childElementCount === 0) return;
  for (const item of els.tocList.children) {
    if (!item.dataset || item.dataset.spine === undefined) continue;
    const itemKey = `${item.dataset.spine}|${item.dataset.anchor || ''}`;
    item.classList.toggle('active', itemKey === key);
  }
}

function scrollActiveTocIntoView() {
  const active = els.tocList.querySelector('.toc-item.active');
  if (!active) return;
  active.scrollIntoView({ block: 'center' });
}

/* ------------------------------------------------------------------ */
/* Drawers / help / toast                                              */
/* ------------------------------------------------------------------ */

function openDrawer(name) {
  closeDrawers();
  state.drawer = name;
  const drawer = name === 'toc' ? els.tocDrawer : els.settingsDrawer;
  els.scrim.classList.add('open');
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  els.tocToggle.setAttribute('aria-expanded', name === 'toc' ? 'true' : 'false');
  els.settingsToggle.setAttribute('aria-expanded', name === 'settings' ? 'true' : 'false');
  if (name === 'toc') {
    renderToc(els.tocFilter.value);
    requestAnimationFrame(scrollActiveTocIntoView);
  }
}

function toggleToc() {
  if (state.drawer === 'toc') closeDrawers();
  else openDrawer('toc');
}

function toggleSettings() {
  if (state.drawer === 'settings') closeDrawers();
  else openDrawer('settings');
}

function closeDrawers() {
  state.drawer = null;
  els.scrim.classList.remove('open');
  els.tocDrawer.classList.remove('open');
  els.settingsDrawer.classList.remove('open');
  els.tocDrawer.setAttribute('aria-hidden', 'true');
  els.settingsDrawer.setAttribute('aria-hidden', 'true');
  els.tocToggle.setAttribute('aria-expanded', 'false');
  els.settingsToggle.setAttribute('aria-expanded', 'false');
}

function openHelp() {
  closeDrawers();
  els.helpModal.hidden = false;
  els.helpClose.focus({ preventScroll: true });
}

function closeHelp() {
  els.helpModal.hidden = true;
}

function toast(message, ms = 2400) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => els.toast.classList.remove('show'), ms);
}

/* ------------------------------------------------------------------ */
/* Reader: content events                                              */
/* ------------------------------------------------------------------ */

function bindContent(doc) {
  doc.addEventListener('click', onContentClick);
  doc.addEventListener('keydown', onContentKey);
  doc.addEventListener('wheel', onContentWheel, { passive: false });
  doc.addEventListener('touchstart', onTouchStart, { passive: true });
  doc.addEventListener('touchend', onTouchEnd, { passive: true });
  doc.addEventListener('mouseup', onContentMouseUp);
  doc.addEventListener('keyup', onContentKeyUp);
  const selectionChanged = debounce(() => {
    if (doc === state.doc) handleSelectionTranslate();
  }, 180);
  doc.addEventListener('selectionchange', selectionChanged);
  doc.addEventListener('touchend', selectionChanged, { passive: true });
  doc.defaultView.addEventListener('scroll', onContentScroll, { passive: true });
  for (const img of doc.images) {
    if (!img.complete) {
      img.addEventListener(
        'load',
        () => {
          if (doc === state.doc) onLateImage();
        },
        { once: true },
      );
    }
  }
}

const onLateImage = debounce(() => {
  if (!state.doc) return;
  reflowPreservingRatio();
}, 250);

function onContentClick(event) {
  const link = event.target.closest?.('a[href]');
  if (link) {
    closeTranslatePop();
    event.preventDefault();
    handleContentLink(link.getAttribute('href'));
    return;
  }
  if (!docSelectionNonEmpty()) closeTranslatePop();
  if (state.settings.mode !== 'paged' || !state.metrics) return;
  try {
    if (docSelectionNonEmpty()) return;
  } catch {
    /* ignore */
  }
  const rect = els.stage.getBoundingClientRect();
  const ratio = (event.clientX - rect.left) / Math.max(1, rect.width);
  if (ratio < 0.16) prevScreen();
  else if (ratio > 0.84) nextScreen();
}

function docSelectionNonEmpty() {
  const selection = state.doc?.getSelection?.();
  return Boolean(selection && selection.toString().trim());
}

function handleContentLink(href) {
  const raw = (href || '').trim();
  if (!raw || /^(javascript|data|blob):/i.test(raw)) return;
  if (raw.startsWith('#')) {
    if (!jumpToAnchor(raw.slice(1))) toast('Reference not found in this chapter.');
    return;
  }
  let url;
  try {
    url = new URL(raw, els.content.contentWindow.location.href);
  } catch {
    return;
  }
  const decodedPath = safeDecode(url.pathname);
  const currentPath = safeDecode(els.content.contentWindow.location.pathname);
  if (url.origin === location.origin && decodedPath === currentPath && url.hash) {
    if (!jumpToAnchor(url.hash.slice(1))) toast('Reference not found in this chapter.');
    return;
  }
  if (url.origin === location.origin) {
    const index = state.spinePathMap.get(decodedPath) ?? state.spinePathMapLower.get(decodedPath.toLowerCase());
    if (index !== undefined && state.book) {
      const anchor = url.hash ? safeDecode(url.hash.slice(1)) : '';
      openChapter(index, anchor ? { anchor } : { page: 'first' });
      return;
    }
  }
  if (['http:', 'https:', 'mailto:'].includes(url.protocol)) {
    const opened = window.open(url.href, '_blank', 'noopener,noreferrer');
    if (!opened) toast('The browser blocked that link.');
    return;
  }
  toast('This link cannot be opened.');
}

function onContentKey(event) {
  if (handleKey(event)) event.preventDefault();
}

let wheelAccum = 0;
let wheelAt = 0;
let wheelLockUntil = 0;

function onContentWheel(event) {
  if (state.settings.mode !== 'paged') return;
  if (event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  const now = Date.now();
  if (now < wheelLockUntil) return;
  if (now - wheelAt > 320) wheelAccum = 0;
  wheelAt = now;
  const raw = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
  const delta = event.deltaMode === 1 ? raw * 18 : event.deltaMode === 2 ? raw * els.stage.clientHeight : raw;
  wheelAccum += delta;
  if (Math.abs(wheelAccum) < 36) return;
  const direction = wheelAccum > 0 ? 1 : -1;
  wheelAccum = 0;
  wheelLockUntil = now + 380;
  if (direction > 0) nextScreen();
  else prevScreen();
}

let touchStart = null;

function onTouchStart(event) {
  const touch = event.touches[0];
  if (!touch) return;
  touchStart = { x: touch.clientX, y: touch.clientY, at: Date.now() };
}

function onTouchEnd(event) {
  if (!touchStart || state.settings.mode !== 'paged') {
    touchStart = null;
    return;
  }
  const touch = event.changedTouches[0];
  if (!touch) {
    touchStart = null;
    return;
  }
  const dx = touch.clientX - touchStart.x;
  const dy = touch.clientY - touchStart.y;
  const elapsed = Date.now() - touchStart.at;
  touchStart = null;
  if (elapsed > 900 || Math.abs(dx) < 46 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
  if (dx < 0) nextScreen();
  else prevScreen();
}

let scrollFrame = 0;

function onContentScroll() {
  if (state.layouting || scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    if (!state.doc || state.layouting) return;
    if (!els.translatePop.hidden) closeTranslatePop();
    if (state.settings.mode === 'paged' && state.metrics) {
      const scroller = scrollElement();
      const page = Math.round((scroller?.scrollLeft || 0) / state.metrics.W);
      if (page !== state.page) {
        state.page = clamp(page, 0, state.pages - 1);
        updateUI();
        scheduleSave();
      }
    } else {
      updateUI();
      scheduleSave();
    }
  });
}

/* ------------------------------------------------------------------ */
/* Selection translation (English books)                               */
/* ------------------------------------------------------------------ */

const MAX_TRANSLATE_CHARS = 1500;

function isEnglishLanguage(language) {
  const lang = String(language || '').trim().toLowerCase();
  return lang === 'en' || lang.startsWith('en-') || lang === 'eng' || lang === 'english';
}

function looksEnglish(text) {
  const sample = String(text || '').slice(0, 4000);
  const latin = (sample.match(/[A-Za-z]/g) || []).length;
  const cjk = (sample.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  return latin >= 80 && latin > cjk * 4;
}

function translationAllowed() {
  if (!state.settings.translate || !state.book || !state.doc) return false;
  const language = String(state.book.language || '').trim().toLowerCase();
  if (language && !['und', 'unknown', 'zxx'].includes(language)) return isEnglishLanguage(language);
  // Some EPUBs omit the language (or mark it "und"); fall back to the text itself.
  return looksEnglish(state.doc.body?.textContent || '');
}

function closeTranslatePop() {
  clearTimeout(state.translateTimer);
  state.translateSeq += 1;
  if (els.translatePop) {
    els.translatePop.hidden = true;
    els.translatePop.style.left = '';
    els.translatePop.style.top = '';
  }
}

function positionTranslatePop(rect) {
  const pop = els.translatePop;
  pop.hidden = false;
  const frameRect = els.content.getBoundingClientRect();
  const width = pop.offsetWidth;
  const height = pop.offsetHeight;
  const left = frameRect.left + rect.left;
  const right = frameRect.left + rect.right;
  const top = frameRect.top + rect.top;
  const bottom = frameRect.top + rect.bottom;

  let x = left + (right - left) / 2 - width / 2;
  x = clamp(x, 8, Math.max(8, window.innerWidth - width - 8));
  let y = bottom + 10;
  if (y + height > window.innerHeight - 8 && top - height - 10 >= 8) {
    y = top - height - 10;
  }
  y = clamp(y, 8, Math.max(8, window.innerHeight - height - 8));
  pop.style.left = `${Math.round(x)}px`;
  pop.style.top = `${Math.round(y)}px`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function renderTranslationHtml(value) {
  let html = escapeHtml(value);
  html = html.replace(/&lt;strong&gt;([\s\S]*?)&lt;\/strong&gt;/gi, '<strong>$1</strong>');
  html = html.replace(/\*\*([\s\S]+?)\*\*/g, '<strong>$1</strong>');
  return html;
}

const SENTENCE_ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'vs',
  'etc',
  'e.g',
  'i.e',
  'no',
  'fig',
  'vol',
  'ch',
  'pp',
  'p',
]);

function isAbbreviationDot(text, index) {
  const before = text.slice(Math.max(0, index - 12), index);
  const match = /([A-Za-z][A-Za-z.]*)$/.exec(before);
  if (!match) return false;
  const raw = match[1];
  const token = raw.toLowerCase().replace(/\.+$/, '');
  if (SENTENCE_ABBREVIATIONS.has(token)) return true;
  if (/^[A-Z]$/.test(raw)) return true;
  if (/^(?:[A-Za-z]\.)+[A-Za-z]$/.test(raw)) return true;
  return false;
}

function isSentenceTerminator(text, index) {
  const char = text[index];
  if (char === '!' || char === '?') return true;
  if (char !== '.') return false;
  const prev = text[index - 1] || '';
  const next = text[index + 1] || '';
  if (/\d/.test(prev) && /\d/.test(next)) return false;
  if (isAbbreviationDot(text, index)) return false;
  return true;
}

function boundaryAfter(text, index) {
  let cursor = index + 1;
  while (cursor < text.length && /["'”’)\]]/.test(text[cursor])) cursor += 1;
  if (cursor >= text.length || /\s/.test(text[cursor])) return cursor;
  return -1;
}

function normalizeContextWithOffset(raw, offset) {
  let out = '';
  let outOffset = 0;
  let found = false;
  let i = 0;
  while (i < raw.length) {
    if (/\s/.test(raw[i])) {
      const start = i;
      while (i < raw.length && /\s/.test(raw[i])) i += 1;
      if (!found && offset >= start && offset < i) {
        outOffset = out.length;
        found = true;
      }
      if (out.length && !out.endsWith(' ')) out += ' ';
    } else {
      if (!found && i === offset) {
        outOffset = out.length;
        found = true;
      }
      out += raw[i];
      i += 1;
    }
  }
  if (!found && offset >= raw.length) outOffset = out.length;
  const leading = out.length - out.trimStart().length;
  const context = out.trim();
  return { context, offset: clamp(outOffset - leading, 0, context.length) };
}

function shouldUseContext(text) {
  if (!text || text.length > 80) return false;
  if (/[.!?。！？]/.test(text)) return false;
  const words = text.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 4;
}

function extractSentenceContext(doc, range, selectedText) {
  let element = range.startContainer;
  element = element.nodeType === 1 ? element : element.parentElement;
  if (!element) return null;
  const block =
    element.closest?.(
      'p, li, blockquote, td, th, dd, dt, figcaption, h1, h2, h3, h4, h5, h6, pre',
    ) ||
    element.closest?.('div, section, article') ||
    doc.body;
  if (!block) return null;
  try {
    const prefixRange = doc.createRange();
    prefixRange.selectNodeContents(block);
    prefixRange.setEnd(range.startContainer, range.startOffset);
    const prefix = prefixRange.toString();

    const suffixRange = doc.createRange();
    suffixRange.selectNodeContents(block);
    suffixRange.setStart(range.endContainer, range.endOffset);
    const suffix = suffixRange.toString();

    const selected = range.toString();
    const full = prefix + selected + suffix;
    const selStart = prefix.length;
    const selEnd = selStart + selected.length;

    let start = Math.max(0, selStart - 400);
    let end = Math.min(full.length, selEnd + 400);

    for (let i = selStart - 1; i >= Math.max(0, selStart - 800); i -= 1) {
      if (full[i] === '\n') {
        start = i + 1;
        break;
      }
      if (/[.!?]/.test(full[i]) && isSentenceTerminator(full, i)) {
        const boundary = boundaryAfter(full, i);
        if (boundary !== -1 && boundary <= selStart) {
          start = boundary;
          break;
        }
      }
    }

    for (let i = selEnd; i < Math.min(full.length, selEnd + 800); i += 1) {
      if (full[i] === '\n') {
        end = i;
        break;
      }
      if (/[.!?]/.test(full[i]) && isSentenceTerminator(full, i)) {
        const boundary = boundaryAfter(full, i);
        if (boundary !== -1) {
          end = boundary;
          break;
        }
      }
    }

    let rawSentence = full.slice(start, end);
    const trimLeft = rawSentence.length - rawSentence.trimStart().length;
    rawSentence = rawSentence.trim();
    if (!rawSentence) return null;
    const selectionOffset = selStart - start - trimLeft;
    if (selectionOffset < 0 || selectionOffset > rawSentence.length) return null;
    const normalized = normalizeContextWithOffset(rawSentence, selectionOffset);
    if (!normalized.context || normalized.context.length > 1200) return null;
    return normalized;
  } catch {
    return null;
  }
}

function showTranslation(text, rect, context = '', offset = null) {
  const seq = ++state.translateSeq;
  const cacheKey = context ? `${text}\u0000${context}\u0000${offset ?? ''}` : text;
  els.translateResult.textContent = '翻译中…';
  els.translateResult.className = 'translate-result loading';
  positionTranslatePop(rect);

  const cached = state.translateCache.get(cacheKey);
  if (cached) {
    els.translateResult.innerHTML = renderTranslationHtml(cached);
    els.translateResult.className = 'translate-result';
    positionTranslatePop(rect);
    return;
  }

  state.translateTimer = setTimeout(async () => {
    try {
      const body = context ? { text, context } : { text };
      if (context && offset != null) body.offset = offset;
      const response = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => ({}));
      if (seq !== state.translateSeq) return;
      if (!response.ok) throw new Error(payload.error || `Translation failed (${response.status})`);
      const translation = payload.translation || '';
      if (state.translateCache.size > 300) {
        state.translateCache.delete(state.translateCache.keys().next().value);
      }
      state.translateCache.set(cacheKey, translation);
      if (translation) els.translateResult.innerHTML = renderTranslationHtml(translation);
      else els.translateResult.textContent = '未返回译文。';
      els.translateResult.className = 'translate-result';
      positionTranslatePop(rect);
    } catch {
      if (seq !== state.translateSeq) return;
      els.translateResult.textContent = '翻译失败，请重试。';
      els.translateResult.className = 'translate-result error';
      positionTranslatePop(rect);
    }
  }, 80);
}

function handleSelectionTranslate() {
  if (!translationAllowed()) {
    if (!els.translatePop.hidden) closeTranslatePop();
    return;
  }
  const selection = state.doc?.getSelection?.();
  if (!selection || !selection.rangeCount) {
    if (!els.translatePop.hidden) closeTranslatePop();
    return;
  }
  const text = selection
    .toString()
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) {
    if (!els.translatePop.hidden) closeTranslatePop();
    return;
  }
  if (text.length > MAX_TRANSLATE_CHARS) {
    closeTranslatePop();
    toast(`Selection is too long to translate (max ${MAX_TRANSLATE_CHARS} characters).`);
    return;
  }

  let range = null;
  let rect = null;
  try {
    range = selection.getRangeAt(0);
    rect = range.getBoundingClientRect();
  } catch {
    rect = null;
  }
  if (!rect || (!rect.width && !rect.height)) {
    rect = { left: 12, right: 220, top: 80, bottom: 104 };
  }

  let context = '';
  let offset = null;
  if (range && shouldUseContext(text)) {
    const info = extractSentenceContext(state.doc, range, text);
    if (info) {
      context = info.context;
      offset = info.offset;
    }
  }
  showTranslation(text, rect, context, offset);
}

function onContentMouseUp() {
  if (!state.doc) return;
  setTimeout(() => {
    if (state.doc) handleSelectionTranslate();
  }, 0);
}

function onContentKeyUp(event) {
  if (!state.doc) return;
  if (event.shiftKey || ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
    handleSelectionTranslate();
  }
}

/* ------------------------------------------------------------------ */
/* Reader: progress                                                    */
/* ------------------------------------------------------------------ */

function buildProgress() {
  const book = state.book;
  if (!book) return null;
  const ratio = getRatio();
  const percent = overallProgress();
  return {
    chapter: state.chapter,
    ratio: Math.round(ratio * 10000) / 10000,
    percent: Math.round(percent * 10000) / 10000,
    updated: Date.now(),
  };
}

function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => flushSave(), 700);
}

function flushSave(beacon = false) {
  clearTimeout(state.saveTimer);
  const entry = buildProgress();
  if (!entry || !state.book) return;
  state.progress[state.book.id] = entry;
  saveJSON(PROGRESS_KEY, state.progress);
  const payload = JSON.stringify({
    id: state.book.id,
    chapter: entry.chapter,
    ratio: entry.ratio,
    percent: entry.percent,
  });
  try {
    if (beacon && navigator.sendBeacon) {
      navigator.sendBeacon('/api/progress', new Blob([payload], { type: 'application/json' }));
    } else {
      fetch('/api/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    /* ignore network hiccups */
  }
}

/* ------------------------------------------------------------------ */
/* Keyboard                                                           */
/* ------------------------------------------------------------------ */

function isTypingTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function handleKey(event) {
  if (event.defaultPrevented) return false;
  const key = event.key;

  if (key === 'Escape') {
    if (!els.helpModal.hidden) {
      closeHelp();
      return true;
    }
    if (!els.translatePop.hidden) {
      closeTranslatePop();
      return true;
    }
    if (state.drawer) {
      closeDrawers();
      return true;
    }
    if (state.view === 'reader') {
      location.hash = '';
      return true;
    }
    return false;
  }

  if (!els.helpModal.hidden) return false;
  if (state.view !== 'reader' || isTypingTarget(event.target)) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;

  switch (key) {
    case 'ArrowRight':
    case 'PageDown':
      nextScreen();
      return true;
    case 'ArrowLeft':
    case 'PageUp':
      prevScreen();
      return true;
    case ' ':
      if (event.shiftKey) prevScreen();
      else nextScreen();
      return true;
    case 'ArrowDown':
      if (state.settings.mode === 'scroll') {
        scrollElement()?.scrollBy({ top: els.stage.clientHeight * 0.2, behavior: 'smooth' });
        return true;
      }
      nextScreen();
      return true;
    case 'ArrowUp':
      if (state.settings.mode === 'scroll') {
        scrollElement()?.scrollBy({ top: -els.stage.clientHeight * 0.2, behavior: 'smooth' });
        return true;
      }
      prevScreen();
      return true;
    case 'Home':
      if (state.settings.mode === 'paged') setPage(0);
      else applyRatio(0);
      return true;
    case 'End':
      if (state.settings.mode === 'paged') setPage(state.pages - 1);
      else applyRatio(1);
      return true;
    case '[':
      prevChapter();
      return true;
    case ']':
      nextChapter();
      return true;
    case 't':
    case 'T':
      toggleToc();
      return true;
    case 'a':
    case 'A':
      toggleSettings();
      return true;
    case 'f':
    case 'F':
      toggleFullscreen();
      return true;
    case '?':
      openHelp();
      return true;
    default:
      return false;
  }
}

/* ------------------------------------------------------------------ */
/* Fullscreen                                                         */
/* ------------------------------------------------------------------ */

function toggleFullscreen() {
  if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  } else if (document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else {
    toast('Fullscreen is not available in this browser.');
  }
}

function syncFullscreenIcon() {
  const active = Boolean(document.fullscreenElement);
  els.fullscreen.querySelector('use')?.setAttribute('href', active ? '#i-collapse' : '#i-expand');
  setTimeout(() => {
    if (state.doc) reflowPreservingRatio();
  }, 120);
}

/* ------------------------------------------------------------------ */
/* Library interactions                                               */
/* ------------------------------------------------------------------ */

async function refreshLibrary() {
  els.refresh.classList.add('spinning');
  try {
    const data = await api('/api/library?refresh=1');
    state.books = data.books;
    state.bookCache.clear();
    mergeProgress(data.progress);
    renderLibrary();
    toast('Library refreshed.');
  } catch (error) {
    toast(error.message || 'Could not refresh the library.');
  } finally {
    els.refresh.classList.remove('spinning');
  }
}

function setSort(value) {
  state.sort = value;
  saveJSON(SORT_KEY, value);
  els.sort.value = value;
  renderLibrary();
}

/* ------------------------------------------------------------------ */
/* Wiring                                                             */
/* ------------------------------------------------------------------ */

function bindUI() {
  els.search.addEventListener('input', renderLibrary);
  els.sort.addEventListener('change', () => setSort(els.sort.value));
  els.refresh.addEventListener('click', refreshLibrary);
  els.themeToggle.addEventListener('click', cycleTheme);
  els.themeCycle.addEventListener('click', cycleTheme);

  els.continueCard.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      els.continueCard.click();
    }
  });

  els.back.addEventListener('click', () => {
    location.hash = '';
  });
  els.tocToggle.addEventListener('click', toggleToc);
  els.tocClose.addEventListener('click', closeDrawers);
  els.settingsToggle.addEventListener('click', toggleSettings);
  els.settingsClose.addEventListener('click', closeDrawers);
  els.scrim.addEventListener('click', closeDrawers);
  els.tocFilter.addEventListener('input', () => renderToc(els.tocFilter.value));
  els.prev.addEventListener('click', prevScreen);
  els.next.addEventListener('click', nextScreen);
  els.fullscreen.addEventListener('click', toggleFullscreen);
  els.helpClose.addEventListener('click', closeHelp);
  els.helpModal.addEventListener('click', (event) => {
    if (event.target === els.helpModal) closeHelp();
  });
  els.shortcuts.addEventListener('click', openHelp);
  els.loadingRetry.addEventListener('click', () => {
    const retry = state.retry;
    state.retry = null;
    hideLoading();
    if (retry) retry();
  });

  els.themeOptions.addEventListener('click', (event) => {
    const button = event.target.closest('[data-theme]');
    if (button) setTheme(button.dataset.theme);
  });
  els.modeOptions.addEventListener('click', (event) => {
    const button = event.target.closest('[data-mode]');
    if (button && button.dataset.mode !== state.settings.mode) updateSetting('mode', button.dataset.mode);
  });
  els.fontOptions.addEventListener('click', (event) => {
    const button = event.target.closest('[data-font]');
    if (button) updateSetting('font', button.dataset.font);
  });
  els.widthOptions.addEventListener('click', (event) => {
    const button = event.target.closest('[data-width]');
    if (button) updateSetting('width', button.dataset.width);
  });
  els.translateOptions.addEventListener('click', (event) => {
    const button = event.target.closest('[data-translate]');
    if (button) updateSetting('translate', button.dataset.translate === 'on');
  });
  els.translatePop.addEventListener('pointerdown', (event) => event.stopPropagation());
  els.settingsDrawer.addEventListener('click', (event) => {
    const button = event.target.closest('[data-step]');
    if (!button) return;
    const direction = Number(button.dataset.dir);
    if (button.dataset.step === 'size') {
      updateSetting('size', clamp(state.settings.size + direction, 14, 30));
    } else if (button.dataset.step === 'lineHeight') {
      const next = Math.round((state.settings.lineHeight + direction * 0.1) * 10) / 10;
      updateSetting('lineHeight', clamp(next, 1.3, 2.4));
    }
  });
  els.resetSettings.addEventListener('click', () => {
    state.settings = { ...DEFAULTS };
    saveJSON(SETTINGS_KEY, state.settings);
    applyTheme();
    syncSettingsUI();
    reflowSoon();
    toast('Reading settings reset.');
  });

  window.addEventListener('keydown', (event) => {
    if (handleKey(event)) event.preventDefault();
  });

  window.addEventListener('hashchange', route);
  document.addEventListener('fullscreenchange', syncFullscreenIcon);

  window.addEventListener('pagehide', () => flushSave(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave(true);
  });

  const resizeObserver = new ResizeObserver(
    debounce(() => {
      if (state.doc) reflowPreservingRatio();
    }, 120),
  );
  resizeObserver.observe(els.stage);
}

async function boot() {
  state.settings = loadSettings();
  state.sort = loadJSON(SORT_KEY, 'recent');
  if (!['recent', 'title', 'author'].includes(state.sort)) state.sort = 'recent';
  els.sort.value = state.sort;
  applyTheme();
  syncSettingsUI();
  bindUI();

  try {
    const data = await api('/api/library');
    state.books = data.books || [];
    mergeProgress(data.progress || {});
    renderLibrary();
  } catch (error) {
    els.libLoading.hidden = true;
    els.empty.hidden = false;
    els.empty.querySelector('.empty-title').textContent = 'The library could not be loaded';
    els.empty.querySelector('.muted').textContent = error.message || 'Is the server running?';
  }

  await route();
}

boot();
