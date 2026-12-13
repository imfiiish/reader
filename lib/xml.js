'use strict';

/**
 * A tiny, forgiving XML parser.
 *
 * It does not validate, does not resolve namespaces and does not care about
 * doctypes. It produces plain nodes:
 *
 *   { name, local, attrs, children, parent? }
 *   { text: '...' }
 *
 * which is everything an EPUB reader needs. Namespace prefixes stay in
 * `name` ("dc:title") while `local` is the part after the colon ("title").
 */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  shy: '\u00ad',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  middot: '\u00b7',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
};

function codePoint(value) {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) return null;
  try {
    return String.fromCodePoint(value);
  } catch {
    return null;
  }
}

function decodeEntities(input) {
  if (!input || input.indexOf('&') === -1) return input;
  return input.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const parsed = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return codePoint(parsed) ?? match;
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

function parseAttrs(source) {
  const attrs = {};
  if (!source) return attrs;
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  while ((match = re.exec(source))) {
    const key = match[1];
    if (!key || key === '/') continue;
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeEntities(value);
  }
  return attrs;
}

function makeElement(name, attrs, parent) {
  const node = {
    name,
    local: name.includes(':') ? name.slice(name.lastIndexOf(':') + 1) : name,
    attrs,
    children: [],
    parent: parent || null,
  };
  return node;
}

function appendText(parent, value) {
  if (!value) return;
  const last = parent.children[parent.children.length - 1];
  if (last && typeof last.text === 'string') {
    last.text += value;
  } else {
    parent.children.push({ text: value });
  }
}

function parseXML(input) {
  const source = String(input == null ? '' : input).replace(/^\uFEFF/, '');
  const root = makeElement('#document', {}, null);
  const stack = [root];
  const tokenRe =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>|<\/\s*([^\s>]+)\s*>|<([A-Za-z_][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)\s*>/gi;
  let lastIndex = 0;
  let match;

  // Text between the previous token and this one.
  const flushText = (upTo) => {
    if (upTo <= lastIndex) return;
    appendText(stack[stack.length - 1], decodeEntities(source.slice(lastIndex, upTo)));
    lastIndex = upTo;
  };

  while ((match = tokenRe.exec(source))) {
    const token = match[0];
    flushText(match.index);

    if (token.startsWith('<!--')) {
      // comment: ignore
    } else if (token.startsWith('<![CDATA[')) {
      appendText(stack[stack.length - 1], token.slice(9, -3));
    } else if (token.startsWith('<?') || token.startsWith('<!')) {
      // processing instruction / doctype: ignore
    } else if (token.startsWith('</')) {
      const name = (match[1] || '').trim();
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].name.toLowerCase() === name.toLowerCase()) {
          stack.length = i;
          break;
        }
      }
    } else {
      const name = match[2];
      const attrs = parseAttrs(match[3] || '');
      const selfClosing = match[4] === '/';
      const node = makeElement(name, attrs, stack[stack.length - 1]);
      stack[stack.length - 1].children.push(node);
      if (!selfClosing) stack.push(node);
    }
    lastIndex = tokenRe.lastIndex;
  }
  flushText(source.length);
  return root;
}

function childElements(node) {
  if (!node || !node.children) return [];
  return node.children.filter((child) => typeof child.name === 'string');
}

function findChild(node, localName) {
  const wanted = localName.toLowerCase();
  return childElements(node).find((child) => child.local.toLowerCase() === wanted) || null;
}

function findChildren(node, localName) {
  const wanted = localName.toLowerCase();
  return childElements(node).filter((child) => child.local.toLowerCase() === wanted);
}

function findAll(node, localName, results = []) {
  const wanted = localName.toLowerCase();
  for (const child of childElements(node)) {
    if (child.local.toLowerCase() === wanted) results.push(child);
    findAll(child, localName, results);
  }
  return results;
}

function textContent(node) {
  if (!node) return '';
  if (typeof node.text === 'string') return node.text;
  let out = '';
  for (const child of node.children || []) {
    if (typeof child.text === 'string') out += child.text;
    else out += textContent(child);
  }
  return out;
}

function attr(node, name) {
  if (!node || !node.attrs) return null;
  if (Object.prototype.hasOwnProperty.call(node.attrs, name)) return node.attrs[name];
  const wanted = name.toLowerCase();
  for (const key of Object.keys(node.attrs)) {
    if (key.toLowerCase() === wanted) return node.attrs[key];
  }
  // Also try matching on the local part ("type" vs "epub:type").
  for (const key of Object.keys(node.attrs)) {
    const local = key.includes(':') ? key.slice(key.lastIndexOf(':') + 1) : key;
    if (local.toLowerCase() === wanted) return node.attrs[key];
  }
  return null;
}

function hasAttrValue(node, name, needle) {
  const value = attr(node, name);
  if (!value) return false;
  return value.toLowerCase().split(/\s+/).includes(needle.toLowerCase());
}

module.exports = {
  parseXML,
  decodeEntities,
  findChild,
  findChildren,
  findAll,
  textContent,
  attr,
  hasAttrValue,
  childElements,
};
