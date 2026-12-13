'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');
const { parseXML, findAll, findChild, findChildren, attr, textContent, hasAttrValue } = require('./xml');

const MAX_BUFFER = 96 * 1024 * 1024;

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { maxBuffer: MAX_BUFFER, encoding: 'buffer', ...options }, (error, stdout, stderr) => {
      if (error && !stdout?.length) {
        error.stderr = stderr?.toString() || '';
        reject(error);
        return;
      }
      resolve(stdout);
    });
  });
}

/** Lists the entries inside a zip/epub archive, with their uncompressed sizes. */
async function listZipEntries(filePath) {
  const out = await run('unzip', ['-l', filePath]);
  const entries = [];
  for (const line of out.toString('utf8').split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(.+)$/.exec(line);
    if (!match) continue;
    const name = match[2].trim();
    if (!name || name.endsWith('/')) continue;
    entries.push({ name, size: Number(match[1]) });
  }
  return entries;
}

/** Lists the entry names inside a zip/epub archive. */
async function listZip(filePath) {
  const entries = await listZipEntries(filePath);
  if (entries.length) return entries.map((entry) => entry.name);
  // Fall back to a plain name listing for unusual archives.
  const out = await run('unzip', ['-Z1', filePath]);
  return out
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.endsWith('/') && !line.startsWith('Archive:'));
}

/** Reads a single entry from an archive, without extracting anything to disk. */
async function readZipEntry(filePath, entryName) {
  return run('unzip', ['-p', filePath, entryName]);
}

/** Extracts the whole archive into `destination`. */
async function extractZip(filePath, destination) {
  await run('unzip', ['-qq', '-o', filePath, '-d', destination]);
}

function decodeBuffer(buffer) {
  if (!buffer || buffer.length === 0) return '';
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  if (buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  const head = buffer.subarray(0, 512).toString('latin1');
  const declared = /encoding\s*=\s*["']([^"']+)["']/i.exec(head);
  if (declared && !/^utf-?8$/i.test(declared[1])) {
    try {
      return new TextDecoder(declared[1].trim()).decode(buffer);
    } catch {
      /* unknown label: fall through to utf-8 */
    }
  }
  return buffer.toString('utf8');
}

function cleanText(input) {
  return String(input || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripMarkup(input) {
  return cleanText(
    String(input || '')
      .replace(/<\s*(br|p|div|li)[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/ ?\n ?/g, '\n')
    .trim();
}

/** Resolves an href found inside `baseDir` to a normalized archive path. */
function resolveHref(baseDir, href) {
  if (!href) return null;
  let raw = String(href).trim();
  if (!raw) return null;
  let anchor = '';
  const hash = raw.indexOf('#');
  if (hash !== -1) {
    anchor = raw.slice(hash + 1);
    raw = raw.slice(0, hash);
  }
  const query = raw.indexOf('?');
  if (query !== -1) raw = raw.slice(0, query);
  if (!raw) return { path: null, anchor };
  try {
    raw = decodeURIComponent(raw);
  } catch {
    /* keep the raw string when it is not valid percent-encoding */
  }
  raw = raw.replace(/\\/g, '/');
  const joined = raw.startsWith('/')
    ? path.posix.normalize(raw.slice(1))
    : path.posix.normalize(path.posix.join(baseDir || '', raw));
  if (!joined || joined === '.' || joined.startsWith('..')) return { path: null, anchor };
  return { path: joined.replace(/^\.\//, ''), anchor };
}

function dirOf(zipPath) {
  const dir = path.posix.dirname(zipPath || '');
  return dir === '.' ? '' : dir;
}

function makeFileLookup(names) {
  const lookup = new Map();
  for (const name of names) {
    const key = name.toLowerCase();
    if (!lookup.has(key)) lookup.set(key, name);
  }
  return lookup;
}

function metaEntry(metadataNode, name) {
  const metas = findAll(metadataNode, 'meta');
  const hit = metas.find((node) => (attr(node, 'name') || '').toLowerCase() === name);
  return hit ? attr(hit, 'content') : null;
}

async function readCoverFromPage(read, files, pagePath) {
  let doc;
  try {
    doc = parseXML(decodeBuffer(await read(pagePath)));
  } catch {
    return null;
  }
  const images = [...findAll(doc, 'img'), ...findAll(doc, 'image')];
  for (const image of images) {
    const src = attr(image, 'src') || attr(image, 'xlink:href') || attr(image, 'href');
    const resolved = resolveHref(dirOf(pagePath), src);
    if (resolved?.path && files.has(resolved.path.toLowerCase())) {
      return files.get(resolved.path.toLowerCase());
    }
  }
  return null;
}

function prettyFileName(zipPath) {
  const base = path.posix
    .basename(zipPath)
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+(split|part)\s*\d+$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return '';
  // Generic names such as "part0034" or "index" are not useful labels.
  if (/^(index|content|part|section|chapter|text|split)?[\s\d.]*$/i.test(base)) return '';
  return base.length > 1 ? base.charAt(0).toUpperCase() + base.slice(1) : base;
}

function collectNavToc(doc, baseDir) {
  const navs = findAll(doc, 'nav');
  const isToc = (nav) =>
    hasAttrValue(nav, 'epub:type', 'toc') ||
    hasAttrValue(nav, 'type', 'toc') ||
    hasAttrValue(nav, 'role', 'doc-toc') ||
    (attr(nav, 'id') || '').toLowerCase() === 'toc';
  const nav = navs.find(isToc) || navs[0];
  if (!nav) return [];
  const out = [];
  const walk = (list, depth) => {
    for (const li of findChildren(list, 'li')) {
      const anchor = findChild(li, 'a') || findChild(li, 'span');
      if (anchor) {
        const label = cleanText(textContent(anchor));
        const href = attr(anchor, 'href');
        if (label && href) {
          const resolved = resolveHref(baseDir, href);
          if (resolved?.path) out.push({ label, path: resolved.path, anchor: resolved.anchor, depth });
        }
      }
      for (const sub of [...findChildren(li, 'ol'), ...findChildren(li, 'ul')]) {
        walk(sub, depth + 1);
      }
    }
  };
  const topLists = findChildren(nav, 'ol').concat(findChildren(nav, 'ul'));
  for (const list of topLists) walk(list, 0);
  if (!topLists.length) walk(nav, 0);
  return out;
}

function collectNcxToc(doc, baseDir) {
  const out = [];
  const walk = (navPoint, depth) => {
    const labelNode = findChild(navPoint, 'navLabel');
    const label = cleanText(textContent(labelNode ? findChild(labelNode, 'text') || labelNode : navPoint));
    const content = findChild(navPoint, 'content');
    const src = content ? attr(content, 'src') : null;
    if (label && src) {
      const resolved = resolveHref(baseDir, src);
      if (resolved?.path) out.push({ label, path: resolved.path, anchor: resolved.anchor, depth });
    }
    for (const child of findChildren(navPoint, 'navPoint')) walk(child, depth + 1);
  };
  const navMap = findAll(doc, 'navMap')[0];
  if (navMap) for (const point of findChildren(navMap, 'navPoint')) walk(point, 0);
  return out;
}

/**
 * Reads all the metadata a reader needs straight out of the archive.
 * Only a handful of files are read; nothing is extracted.
 */
async function parseEpub(filePath, fallbackTitle) {
  const entries = await listZipEntries(filePath);
  const names = entries.length ? entries.map((entry) => entry.name) : await listZip(filePath);
  const sizeByPath = new Map(entries.map((entry) => [entry.name.toLowerCase(), entry.size]));
  const files = makeFileLookup(names);
  const read = async (entryPath) => {
    const actual = files.get(String(entryPath).toLowerCase()) || entryPath;
    return readZipEntry(filePath, actual);
  };

  let opfPath = null;
  if (files.has('meta-inf/container.xml')) {
    try {
      const container = parseXML(decodeBuffer(await read('META-INF/container.xml')));
      const rootfiles = findAll(container, 'rootfile');
      for (const rootfile of rootfiles) {
        const candidate = attr(rootfile, 'full-path');
        if (candidate && files.has(candidate.toLowerCase())) {
          opfPath = files.get(candidate.toLowerCase());
          break;
        }
      }
    } catch {
      /* fall back to scanning for an .opf below */
    }
  }
  if (!opfPath) opfPath = names.find((name) => /\.opf$/i.test(name)) || null;
  if (!opfPath) throw new Error('EPUB has no package document (.opf)');

  const opfDir = dirOf(opfPath);
  const doc = parseXML(decodeBuffer(await read(opfPath)));
  const pkg = findAll(doc, 'package')[0] || doc;
  const metadataNode = findChild(pkg, 'metadata') || findAll(pkg, 'metadata')[0] || pkg;

  const title =
    cleanText(textContent(findChild(metadataNode, 'title'))) ||
    cleanText(fallbackTitle) ||
    path.posix.basename(opfPath, '.opf');
  const authors = findAll(metadataNode, 'creator')
    .map((node) => cleanText(textContent(node)))
    .filter(Boolean);
  const description = stripMarkup(textContent(findChild(metadataNode, 'description')));
  const subjects = findAll(metadataNode, 'subject')
    .map((node) => cleanText(textContent(node)))
    .filter(Boolean);
  const language = cleanText(textContent(findChild(metadataNode, 'language')));
  const publisher = cleanText(textContent(findChild(metadataNode, 'publisher')));
  const date = cleanText(textContent(findChild(metadataNode, 'date')));
  const series = cleanText(metaEntry(metadataNode, 'calibre:series'));

  // ---- manifest -----------------------------------------------------------
  const manifest = new Map();
  for (const item of findAll(pkg, 'item')) {
    const id = attr(item, 'id');
    const href = attr(item, 'href');
    if (!id || !href) continue;
    const resolved = resolveHref(opfDir, href);
    if (!resolved?.path) continue;
    const actual = files.get(resolved.path.toLowerCase());
    if (!actual) continue;
    manifest.set(id, {
      id,
      path: actual,
      mediaType: (attr(item, 'media-type') || '').toLowerCase(),
      properties: (attr(item, 'properties') || '').toLowerCase(),
    });
  }

  // ---- spine --------------------------------------------------------------
  const spineNode = findChild(pkg, 'spine');
  const spineItems = [];
  for (const itemref of findAll(spineNode || pkg, 'itemref')) {
    const item = manifest.get(attr(itemref, 'idref'));
    if (!item) continue;
    spineItems.push({ ...item, linear: (attr(itemref, 'linear') || 'yes').toLowerCase() !== 'no' });
  }
  if (!spineItems.length) {
    // Broken spine: fall back to every XHTML document, in archive order.
    for (const item of manifest.values()) {
      if (/x?html/.test(item.mediaType)) spineItems.push({ ...item, linear: true });
    }
  }
  if (!spineItems.length) throw new Error('EPUB has no readable spine');

  // ---- table of contents --------------------------------------------------
  const navItem =
    [...manifest.values()].find((item) => item.properties.split(/\s+/).includes('nav')) || null;
  const ncxItemId = spineNode ? attr(spineNode, 'toc') : null;
  const ncxItem =
    (ncxItemId && manifest.get(ncxItemId)) ||
    [...manifest.values()].find((item) => item.mediaType.includes('dtbncx')) ||
    [...manifest.values()].find((item) => /\.ncx$/i.test(item.path)) ||
    null;

  let toc = [];
  if (navItem) {
    try {
      toc = collectNavToc(parseXML(decodeBuffer(await read(navItem.path))), dirOf(navItem.path));
    } catch {
      toc = [];
    }
  }
  if (!toc.length && ncxItem) {
    try {
      toc = collectNcxToc(parseXML(decodeBuffer(await read(ncxItem.path))), dirOf(ncxItem.path));
    } catch {
      toc = [];
    }
  }

  if (!toc.length) {
    // Some books ship without any TOC at all: build one from the spine.
    const canRead = spineItems.length <= 40;
    for (const item of spineItems) {
      let label = '';
      if (canRead && /x?html/.test(item.mediaType)) {
        try {
          const chapterDoc = parseXML(decodeBuffer(await read(item.path)));
          const heading = ['h1', 'h2', 'h3', 'h4']
            .map((tag) => findAll(chapterDoc, tag)[0])
            .find(Boolean);
          const titleNode = findAll(chapterDoc, 'title')[0];
          label = cleanText(textContent(heading || titleNode)).slice(0, 140);
          if (/^(unknown|untitled|document|no title)$/i.test(label)) label = '';
        } catch {
          /* ignore unreadable chapters */
        }
      }
      toc.push({
        label: label || prettyFileName(item.path) || `Section ${spineItems.indexOf(item) + 1}`,
        path: item.path,
        anchor: '',
        depth: 0,
      });
    }
  }

  const spineIndexByPath = new Map();
  spineItems.forEach((item, index) => {
    const key = item.path.toLowerCase();
    if (!spineIndexByPath.has(key)) spineIndexByPath.set(key, index);
  });

  const labelByPath = new Map();
  const seenToc = new Set();
  const tocEntries = [];
  for (const entry of toc) {
    const spineIndex = spineIndexByPath.get(entry.path.toLowerCase());
    if (spineIndex === undefined) continue;
    const key = `${spineIndex}|${entry.anchor}|${entry.label}`;
    if (seenToc.has(key)) continue;
    seenToc.add(key);
    tocEntries.push({
      label: entry.label,
      depth: Math.min(entry.depth || 0, 8),
      spineIndex,
      anchor: entry.anchor || '',
    });
    if (!entry.anchor && !labelByPath.has(spineIndex)) labelByPath.set(spineIndex, entry.label);
  }

  // ---- guide / cover ------------------------------------------------------
  const guide = new Map();
  for (const reference of findAll(pkg, 'reference')) {
    const type = (attr(reference, 'type') || '').toLowerCase();
    const resolved = resolveHref(opfDir, attr(reference, 'href'));
    if (type && resolved?.path) guide.set(type, files.get(resolved.path.toLowerCase()) || resolved.path);
  }

  const coverId = metaEntry(metadataNode, 'cover');
  const imageItems = [...manifest.values()].filter((item) => /^image\//.test(item.mediaType));
  const coverCandidates = [
    coverId ? manifest.get(coverId) : null,
    [...manifest.values()].find((item) => item.properties.split(/\s+/).includes('cover-image')),
    imageItems.find((item) => /cover/i.test(path.posix.basename(item.path))),
    imageItems.find((item) => /cover/i.test(item.path)),
    imageItems[0],
  ].filter(Boolean);

  let cover = null;
  for (const candidate of coverCandidates) {
    if (/^image\//.test(candidate.mediaType)) {
      cover = candidate.path;
      break;
    }
    if (/x?html/.test(candidate.mediaType)) {
      cover = await readCoverFromPage(read, files, candidate.path);
      if (cover) break;
    }
  }
  if (!cover && guide.has('cover')) {
    const guidePath = guide.get('cover');
    if (/\.(jpe?g|png|gif|webp|svg)$/i.test(guidePath)) cover = guidePath;
    else cover = await readCoverFromPage(read, files, guidePath);
  }
  if (!cover) {
    // Last resort: the first spine document for a book usually shows the cover.
    const first = spineItems[0];
    if (first && /x?html/.test(first.mediaType)) {
      cover = await readCoverFromPage(read, files, first.path);
    }
  }

  const author = authors.join(', ');

  return {
    title,
    author,
    authors,
    description,
    subjects,
    language,
    publisher,
    date,
    series,
    opfPath,
    cover,
    spine: spineItems.map((item, index) => ({
      path: item.path,
      mediaType: item.mediaType,
      linear: item.linear,
      label: labelByPath.get(index) || '',
      size: sizeByPath.get(item.path.toLowerCase()) || 0,
    })),
    toc: tocEntries,
    chapterCount: spineItems.length,
    modified: null,
  };
}

module.exports = {
  listZip,
  listZipEntries,
  readZipEntry,
  extractZip,
  parseEpub,
  decodeBuffer,
  resolveHref,
  dirOf,
};
