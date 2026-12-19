'use strict';

const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { parseEpub, listZip, readZipEntry, extractZip } = require('./lib/epub');
const { createTranslator, MAX_TEXT_LENGTH, MAX_CONTEXT_LENGTH } = require('./lib/translate');

const ROOT = __dirname;
const BOOKS_DIR = process.env.BOOKS_DIR ? path.resolve(process.env.BOOKS_DIR) : path.join(ROOT, 'books');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CACHE_DIR = process.env.READER_CACHE ? path.resolve(process.env.READER_CACHE) : path.join(ROOT, '.cache');
const BOOK_CACHE_DIR = path.join(CACHE_DIR, 'books');
const COVER_CACHE_DIR = path.join(CACHE_DIR, 'covers');
const LIBRARY_CACHE_FILE = path.join(CACHE_DIR, 'library.json');
const PROGRESS_FILE = path.join(CACHE_DIR, 'progress.json');
const LIBRARY_CACHE_VERSION = 3;
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '0.0.0.0';

const translator = createTranslator({ root: ROOT, cacheDir: CACHE_DIR, env: process.env });

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.xhtml': 'text/html; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.ncx': 'application/xml; charset=utf-8',
  '.opf': 'application/oebps-package+xml; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
};

const TEXTUAL = new Set(['.html', '.htm', '.xhtml', '.xml', '.ncx', '.opf', '.svg', '.css', '.txt']);

// ---------------------------------------------------------------------------
// small helpers

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function json(res, status, payload, extraHeaders) {
  const body = Buffer.from(JSON.stringify(payload));
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  };
  res.writeHead(status, { ...headers, 'Content-Length': body.length });
  res.end(body);
}

function mimeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function fnv1a(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function makeBookId(fileName) {
  const base = fileName.replace(/\.epub$/i, '');
  const slug = Array.from(base.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, ''))
    .slice(0, 48)
    .join('')
    .toLowerCase();
  return `${slug || 'book'}-${fnv1a(base).slice(0, 6)}`;
}

function encodePath(relPath) {
  return relPath.split('/').map((part) => encodeURIComponent(part)).join('/');
}

async function readBody(req, limit = 128 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function pathExists(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true });
}

// ---------------------------------------------------------------------------
// library

const state = {
  books: new Map(), // id -> { id, file, filePath, meta }
  libraryCache: {},
  scan: null,
  scannedAt: 0,
  extracting: new Map(),
  zipNames: new Map(),
  progress: {},
  progressTimer: null,
};

function bookFilePath(book) {
  return path.join(BOOKS_DIR, book.file);
}

function publicBookCard(book) {
  const meta = book.meta;
  const version = Math.round(book.mtimeMs / 1000);
  return {
    id: book.id,
    title: meta.title,
    author: meta.author,
    cover: meta.cover ? `/api/books/${encodeURIComponent(book.id)}/cover?v=${version}` : null,
    chapterCount: meta.chapterCount,
    language: meta.language,
    size: book.size,
    modified: book.mtimeMs,
  };
}

function publicBook(book) {
  const meta = book.meta;
  const base = `/book/${encodeURIComponent(book.id)}/`;
  return {
    ...publicBookCard(book),
    description: meta.description,
    publisher: meta.publisher,
    date: meta.date,
    series: meta.series,
    subjects: meta.subjects,
    spine: meta.spine.map((item, index) => ({
      index,
      label: item.label || '',
      mediaType: item.mediaType,
      url: base + encodePath(item.path),
      size: item.size || 0,
    })),
    toc: meta.toc,
  };
}

async function loadLibraryCache() {
  try {
    const raw = JSON.parse(await fsp.readFile(LIBRARY_CACHE_FILE, 'utf8'));
    if (raw && typeof raw === 'object' && raw.version === LIBRARY_CACHE_VERSION && raw.entries) {
      state.libraryCache = raw.entries;
    }
  } catch {
    state.libraryCache = {};
  }
}

async function saveLibraryCache() {
  await ensureDir(CACHE_DIR);
  const payload = { version: LIBRARY_CACHE_VERSION, entries: state.libraryCache };
  const tmp = `${LIBRARY_CACHE_FILE}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(payload));
  await fsp.rename(tmp, LIBRARY_CACHE_FILE);
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function scanLibrary(force = false) {
  if (state.scan) return state.scan;
  if (!force && state.scannedAt && Date.now() - state.scannedAt < 5000) return state.books;
  state.scan = (async () => {
    await ensureDir(CACHE_DIR);
    await ensureDir(BOOK_CACHE_DIR);
    await ensureDir(COVER_CACHE_DIR);
    await loadLibraryCache();

    let names = [];
    try {
      names = (await fsp.readdir(BOOKS_DIR)).filter((name) => /\.epub$/i.test(name) && !name.startsWith('.'));
    } catch {
      names = [];
    }

    const entries = await mapWithConcurrency(names, 4, async (fileName) => {
      const filePath = path.join(BOOKS_DIR, fileName);
      let stat;
      try {
        stat = await fsp.stat(filePath);
      } catch {
        return null;
      }
      const id = makeBookId(fileName);
      const cached = state.libraryCache[fileName];
      if (cached && cached.size === stat.size && Math.abs(cached.mtimeMs - stat.mtimeMs) < 1000 && cached.meta) {
        return { id, file: fileName, filePath, size: stat.size, mtimeMs: stat.mtimeMs, meta: cached.meta, parsed: false };
      }
      try {
        const fallback = fileName.replace(/\.epub$/i, '');
        const meta = await parseEpub(filePath, fallback);
        state.libraryCache[fileName] = { size: stat.size, mtimeMs: stat.mtimeMs, meta };
        await fsp
          .readdir(COVER_CACHE_DIR)
          .then((files) => Promise.all(files.filter((f) => f.startsWith(`${id}.`)).map((f) => fsp.rm(path.join(COVER_CACHE_DIR, f), { force: true }))))
          .catch(() => {});
        return { id, file: fileName, filePath, size: stat.size, mtimeMs: stat.mtimeMs, meta, parsed: true };
      } catch (error) {
        console.error(`[reader] could not read ${fileName}: ${error.message}`);
        return null;
      }
    });

    const books = new Map();
    for (const entry of entries) {
      if (!entry) continue;
      // Keep ids unique even if two filenames collide after slugging.
      let id = entry.id;
      if (books.has(id)) id = `${id}-${fnv1a(entry.file).slice(0, 4)}`;
      books.set(id, { ...entry, id });
    }
    state.books = books;

    const known = new Set(names);
    for (const fileName of Object.keys(state.libraryCache)) {
      if (!known.has(fileName)) delete state.libraryCache[fileName];
    }
    if (entries.some((entry) => entry?.parsed)) {
      await saveLibraryCache().catch((error) => console.error('[reader] library cache:', error.message));
    }
    return books;
  })().finally(() => {
    state.scan = null;
    state.scannedAt = Date.now();
  });
  return state.scan;
}

async function findBook(id) {
  await scanLibrary();
  return state.books.get(id) || null;
}

// ---------------------------------------------------------------------------
// extraction + asset serving

function bookCacheDir(id) {
  return path.join(BOOK_CACHE_DIR, id);
}

function extractionStatus(book) {
  const job = state.extracting.get(book.id);
  if (job) return job.status;
  return 'pending';
}

async function isExtracted(book) {
  const marker = path.join(bookCacheDir(book.id), '.ready');
  if (!(await pathExists(marker))) return false;
  try {
    const info = JSON.parse(await fsp.readFile(marker, 'utf8'));
    return info && info.size === book.size && Math.abs(info.mtimeMs - book.mtimeMs) < 1000;
  } catch {
    // An older or unreadable marker: rebuild the extraction to be safe.
    return false;
  }
}

async function ensureExtracted(book) {
  const existing = state.extracting.get(book.id);
  if (existing) return existing.promise;
  if (await isExtracted(book)) return bookCacheDir(book.id);

  const promise = (async () => {
    const finalDir = bookCacheDir(book.id);
    const tmpDir = `${finalDir}.tmp-${process.pid}-${Date.now()}`;
    await ensureDir(BOOK_CACHE_DIR);
    await fsp.rm(tmpDir, { recursive: true, force: true });
    await fsp.rm(finalDir, { recursive: true, force: true });
    await ensureDir(tmpDir);
    try {
      await extractZip(bookFilePath(book), tmpDir);
    } catch (error) {
      // unzip returns a non-zero exit code for harmless warnings; only fail
      // when nothing at all was unpacked.
      const contents = await fsp.readdir(tmpDir).catch(() => []);
      if (!contents.length) {
        await fsp.rm(tmpDir, { recursive: true, force: true });
        throw new Error(`Could not unpack EPUB: ${error.message}`);
      }
    }
    await fsp.writeFile(
      path.join(tmpDir, '.ready'),
      JSON.stringify({ size: book.size, mtimeMs: book.mtimeMs, extracted: new Date().toISOString() }),
    );
    await fsp.rename(tmpDir, finalDir);
    return finalDir;
  })();

  const job = { status: 'running', promise };
  state.extracting.set(book.id, job);
  try {
    const dir = await promise;
    job.status = 'ready';
    return dir;
  } catch (error) {
    job.status = `error: ${error.message}`;
    throw error;
  } finally {
    // Keep a short-lived record so the client sees "ready" at least once.
    setTimeout(() => {
      if (state.extracting.get(book.id) === job) state.extracting.delete(book.id);
    }, 5_000).unref?.();
  }
}

async function zipNameMap(book) {
  let map = state.zipNames.get(book.id);
  if (map) return map;
  const names = await listZip(bookFilePath(book));
  map = new Map(names.map((name) => [name.toLowerCase(), name]));
  state.zipNames.set(book.id, map);
  return map;
}

async function resolveBookAsset(book, relativePath) {
  const clean = path.posix.normalize(relativePath.replace(/\\/g, '/')).replace(/^\.\//, '');
  if (!clean || clean === '.' || clean.startsWith('..') || clean.includes('\0')) return null;
  const base = bookCacheDir(book.id);
  const target = path.join(base, ...clean.split('/'));
  if (!target.startsWith(base + path.sep)) return null;
  try {
    const stat = await fsp.stat(target);
    if (stat.isFile()) return target;
  } catch {
    /* try a case-insensitive lookup below */
  }
  const names = await zipNameMap(book);
  const actual = names.get(clean.toLowerCase());
  if (!actual) return null;
  const fallback = path.join(base, ...actual.split('/'));
  return (await pathExists(fallback)) ? fallback : null;
}

function sniffCharset(buffer, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (!TEXTUAL.has(ext)) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return 'utf-16le';
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return 'utf-16be';
  const head = buffer.subarray(0, 1024).toString('latin1');
  const patterns = [
    /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i,
    /<\?xml[^>]+encoding\s*=\s*["']([\w-]+)/i,
    /@charset\s+["']([\w-]+)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(head);
    if (match) {
      const label = match[1].toLowerCase();
      if (label === 'gb2312' || label === 'gbk') return 'gbk';
      if (label === 'gb18030') return 'gb18030';
      if (label === 'big5') return 'big5';
      if (/^utf-?8$/.test(label)) return 'utf-8';
      return label;
    }
  }
  return 'utf-8';
}

function withCharset(mime, charset) {
  if (!charset || !/^text\/|xml|svg/.test(mime)) return mime;
  if (/charset=/i.test(mime)) return mime.replace(/charset=[^;]+/i, `charset=${charset}`);
  return `${mime}; charset=${charset}`;
}

async function serveFile(req, res, filePath, { cacheSeconds = 3600 } = {}) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    json(res, 404, { error: 'Not found' });
    return;
  }
  const etag = `"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': `public, max-age=${cacheSeconds}` });
    res.end();
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const mime = mimeFor(filePath);
  const headers = {
    'Content-Type': mime,
    'Content-Length': stat.size,
    ETag: etag,
    'Cache-Control': `public, max-age=${cacheSeconds}`,
    'X-Content-Type-Options': 'nosniff',
  };

  const isText = TEXTUAL.has(ext);
  if (isText && stat.size < 8 * 1024 * 1024) {
    const handle = await fsp.open(filePath, 'r');
    try {
      const { buffer } = await handle.read(Buffer.alloc(Math.min(2048, stat.size)), 0, Math.min(2048, stat.size), 0);
      headers['Content-Type'] = withCharset(mime, sniffCharset(buffer, filePath));
    } finally {
      await handle.close();
    }
  }

  const acceptsGzip =
    /gzip/.test(req.headers['accept-encoding'] || '') && /json|javascript|css|xml|text\/html|svg/.test(headers['Content-Type']);
  if (acceptsGzip && stat.size > 2048) {
    delete headers['Content-Length'];
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(zlib.createGzip({ level: 6 })).pipe(res);
    return;
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

async function serveCover(req, res, book) {
  const meta = book.meta;
  if (!meta.cover) {
    json(res, 404, { error: 'This book has no cover' });
    return;
  }
  const ext = path.extname(meta.cover).toLowerCase() || '.img';
  const cachedPath = path.join(COVER_CACHE_DIR, `${book.id}${ext}`);
  if (!(await pathExists(cachedPath))) {
    try {
      const buffer = await readZipEntry(bookFilePath(book), meta.cover);
      await ensureDir(COVER_CACHE_DIR);
      await fsp.writeFile(cachedPath, buffer);
    } catch {
      json(res, 404, { error: 'Cover not available' });
      return;
    }
  }
  await serveFile(req, res, cachedPath, { cacheSeconds: 604800 });
}

// ---------------------------------------------------------------------------
// progress

const progressLoaded = (async () => {
  try {
    const raw = JSON.parse(await fsp.readFile(PROGRESS_FILE, 'utf8'));
    if (raw && typeof raw === 'object') state.progress = raw;
  } catch {
    state.progress = {};
  }
})();

function scheduleProgressSave() {
  clearTimeout(state.progressTimer);
  state.progressTimer = setTimeout(async () => {
    try {
      await ensureDir(CACHE_DIR);
      const tmp = `${PROGRESS_FILE}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(state.progress));
      await fsp.rename(tmp, PROGRESS_FILE);
    } catch (error) {
      console.error('[reader] could not save progress:', error.message);
    }
  }, 250);
  state.progressTimer.unref?.();
}

// ---------------------------------------------------------------------------
// static frontend

const PUBLIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/app.js', 'app.js'],
  ['/style.css', 'style.css'],
  ['/favicon.svg', 'favicon.svg'],
]);

// ---------------------------------------------------------------------------
// routes

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = safeDecode(url.pathname);

  if (req.method === 'GET' || req.method === 'HEAD') {
    const publicFile = PUBLIC_FILES.get(pathname);
    if (publicFile) {
      await serveFile(req, res, path.join(PUBLIC_DIR, publicFile), { cacheSeconds: 300 });
      return;
    }
  }

  if (pathname === '/api/library') {
    await scanLibrary(url.searchParams.get('refresh') === '1');
    await progressLoaded;
    const books = [...state.books.values()].map(publicBookCard);
    books.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
    json(res, 200, { books, progress: state.progress });
    return;
  }

  const apiMatch = /^\/api\/books\/([^/]+)(?:\/(cover|prepare))?$/.exec(pathname);
  if (apiMatch) {
    const book = await findBook(safeDecode(apiMatch[1]));
    if (!book) {
      json(res, 404, { error: 'Book not found' });
      return;
    }
    const action = apiMatch[2];

    if (action === 'cover') {
      await serveCover(req, res, book);
      return;
    }

    if (action === 'prepare') {
      if (req.method !== 'POST' && req.method !== 'GET') {
        json(res, 405, { error: 'Method not allowed' });
        return;
      }
      const extracted = await isExtracted(book);
      if (!extracted && req.method === 'POST') {
        ensureExtracted(book).catch((error) => console.error('[reader] extract:', error.message));
      }
      json(res, 200, {
        id: book.id,
        ready: extracted,
        status: extracted ? 'ready' : extractionStatus(book),
        chapters: book.meta.chapterCount,
      });
      return;
    }

    if (req.method === 'GET') {
      json(res, 200, { book: publicBook(book) });
      return;
    }
    json(res, 405, { error: 'Method not allowed' });
    return;
  }

  if (pathname === '/api/translate') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'Method not allowed' });
      return;
    }
    let payload;
    try {
      payload = JSON.parse((await readBody(req, 32 * 1024)) || '{}');
    } catch {
      json(res, 400, { error: 'Invalid JSON' });
      return;
    }
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!text) {
      json(res, 400, { error: 'No text to translate' });
      return;
    }
    if (text.length > MAX_TEXT_LENGTH) {
      json(res, 400, { error: `Text is too long (max ${MAX_TEXT_LENGTH} characters)` });
      return;
    }
    const context = typeof payload.context === 'string' ? payload.context.trim() : '';
    if (context.length > MAX_CONTEXT_LENGTH) {
      json(res, 400, { error: `Context is too long (max ${MAX_CONTEXT_LENGTH} characters)` });
      return;
    }
    const offset = Number.isFinite(payload.offset) ? Math.max(0, Math.trunc(payload.offset)) : null;
    try {
      const result = await translator.translate({ text, context, offset });
      json(res, 200, result);
    } catch (error) {
      console.error('[reader] translate:', error.message);
      json(res, 502, { error: error.message || 'Translation failed' });
    }
    return;
  }

  if (pathname === '/api/progress') {
    await progressLoaded;
    if (req.method === 'GET') {
      json(res, 200, { progress: state.progress });
      return;
    }
    if (req.method === 'POST') {
      let payload;
      try {
        payload = JSON.parse(await readBody(req) || '{}');
      } catch {
        json(res, 400, { error: 'Invalid JSON' });
        return;
      }
      const id = typeof payload.id === 'string' ? payload.id : '';
      const book = id ? await findBook(id) : null;
      if (!book) {
        json(res, 404, { error: 'Book not found' });
        return;
      }
      const chapter = Number.isFinite(payload.chapter) ? Math.max(0, Math.trunc(payload.chapter)) : 0;
      const ratio = Number.isFinite(payload.ratio) ? Math.min(1, Math.max(0, payload.ratio)) : 0;
      state.progress[book.id] = {
        chapter,
        ratio,
        percent: Number.isFinite(payload.percent) ? Math.min(1, Math.max(0, payload.percent)) : 0,
        updated: Date.now(),
      };
      scheduleProgressSave();
      json(res, 200, { ok: true, progress: state.progress[book.id] });
      return;
    }
    json(res, 405, { error: 'Method not allowed' });
    return;
  }

  if (pathname.startsWith('/book/')) {
    const rest = pathname.slice('/book/'.length);
    const slash = rest.indexOf('/');
    if (slash === -1) {
      json(res, 404, { error: 'Not found' });
      return;
    }
    const id = safeDecode(rest.slice(0, slash));
    const book = await findBook(id);
    if (!book) {
      json(res, 404, { error: 'Book not found' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      json(res, 405, { error: 'Method not allowed' });
      return;
    }
    try {
      await ensureExtracted(book);
    } catch (error) {
      json(res, 500, { error: error.message });
      return;
    }
    const asset = await resolveBookAsset(book, rest.slice(slash + 1));
    if (!asset) {
      json(res, 404, { error: 'Asset not found' });
      return;
    }
    await serveFile(req, res, asset, { cacheSeconds: 3600 });
    return;
  }

  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  json(res, 404, { error: 'Not found' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error('[reader]', error);
    if (!res.headersSent) json(res, 500, { error: 'Internal server error' });
    else res.end();
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try: PORT=4174 npm start`);
    process.exit(1);
  }
  throw error;
});

function isPrivateIPv4(address) {
  const parts = address.split('.').map(Number);
  return (
    parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

function lanAddresses() {
  const addresses = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
    }
  }
  const unique = [...new Set(addresses)];
  const privateAddresses = unique.filter(isPrivateIPv4);
  return privateAddresses.length ? privateAddresses : unique;
}

function displayUrls() {
  if (HOST !== '0.0.0.0' && HOST !== '::') {
    const host = HOST.includes(':') ? `[${HOST}]` : HOST;
    return [`http://${host}:${PORT}`];
  }
  const addresses = lanAddresses();
  if (!addresses.length) return [`http://localhost:${PORT}`];
  return addresses.map((address) => `http://${address}:${PORT}`);
}

scanLibrary()
  .catch((error) => console.error('[reader] library scan:', error.message))
  .finally(() => {
    server.listen(PORT, HOST, () => {
      const count = state.books.size;
      console.log(`Reader is running at ${displayUrls().join(', ')}`);
      console.log(`${count} book${count === 1 ? '' : 's'} in ${BOOKS_DIR}`);
    });
  });
