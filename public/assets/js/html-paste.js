// Rich paste: copied web pages, Google Docs, Notion, Word… put formatted HTML on the clipboard
// next to the plain text. This turns that HTML into note blocks, so a pasted article keeps its
// headings, bold / italic / underline / strikethrough, links, nested lists, checklists, quotes,
// code blocks (with language), tables, images and dividers.
// The HTML is parsed inert (DOMParser: no scripts run, nothing loads) and only text, a few
// formatting marks and http(s) links / images survive. ctrl+shift+v pastes plain text instead.

import * as DOC from '../doc.js';
import { toInline } from './caret.js';

const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'BUTTON', 'NAV', 'FORM', 'SELECT', 'TEXTAREA', 'IFRAME', 'OBJECT', 'CANVAS', 'VIDEO', 'AUDIO', 'HEAD', 'TITLE', 'META', 'LINK']);
const BLOCK = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'FIGURE', 'FIGCAPTION', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'DL', 'DT', 'DD', 'PICTURE', 'DETAILS', 'SUMMARY', 'CENTER', 'ADDRESS', 'BODY']);
const BLOCK_SEL = [...BLOCK].map((t) => t.toLowerCase()).join(', ');
const isBlock = (n) => n.nodeType === 1 && (BLOCK.has(n.tagName) || /^(block|flex|grid|list-item|table)$/.test(n.style?.display || ''));
const LIST = new Set(['li', 'ol', 'todo']);
const safeHttp = (u) => (/^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '');

// Copied from an editor (VS Code, a terminal, GitHub's code view): that's code, not a document.
export function looksLikeCode(html) {
  const docLike = /<(h[1-6]|p|li|blockquote|table|img)[\s>]/i.test(html);
  const mono = /white-space:\s*pre|font-family:[^;"]*(consolas|monaco|menlo|courier|monospace|jetbrains|cascadia|fira code)/i.test(html);
  return mono && !docLike;
}

// Best image URL: the biggest candidate in srcset, else src.
function imgSrc(img) {
  const set = img.getAttribute('srcset') || img.closest('picture')?.querySelector('source[srcset]')?.getAttribute('srcset') || '';
  let best = '';
  let bw = 0;
  for (const part of set.split(',')) {
    const [u, w] = part.trim().split(/\s+/);
    const n = parseFloat(w) || 1;
    if (safeHttp(u) && n >= bw) { best = u; bw = n; }
  }
  return best || safeHttp(img.getAttribute('src'));
}

function prepare(doc) {
  const body = doc.body;
  // drop junk and hidden bits ("Press enter or click to view image in full size" and the like)
  body.querySelectorAll('*').forEach((el) => {
    if (!el.isConnected) return;
    if (SKIP.has(el.tagName) || el.getAttribute('role') === 'button' || el.getAttribute('aria-hidden') === 'true' || el.hidden || /display:\s*none/i.test(el.getAttribute('style') || '')) el.remove();
  });
  // images: settle on one http(s) URL (the biggest from srcset / <picture>), drop the rest
  body.querySelectorAll('img').forEach((img) => {
    const s = imgSrc(img);
    if (s) img.setAttribute('src', s);
    else img.remove();
  });
  body.querySelectorAll('source').forEach((s) => s.remove());
  // Google Docs wraps everything in <b style="font-weight:normal">; such b / strong aren't bold
  body.querySelectorAll('b, strong').forEach((el) => {
    if (/font-weight:\s*(normal|[1-4]00)/i.test(el.getAttribute('style') || '')) {
      const s = doc.createElement('span');
      s.setAttribute('style', (el.getAttribute('style') || '').replace(/font-weight:[^;]*;?/i, ''));
      s.append(...el.childNodes);
      el.replaceWith(s);
    }
  });
  // links: only http(s) / mailto; relative links become plain text
  body.querySelectorAll('a').forEach((a) => {
    const href = (a.getAttribute('href') || '').trim();
    if (/^(https?:|mailto:)/i.test(href)) a.setAttribute('href', href);
    else a.replaceWith(...a.childNodes);
  });
  // whitespace works like in a browser outside <pre>
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const t of texts) if (!t.parentElement?.closest('pre')) t.nodeValue = t.nodeValue.replace(/[\s ]+/g, ' ');
  return body;
}

// inline markdown for an element's content (no block children)
function inline(el, oneLine = false) {
  let x = toInline(el)
    .replace(/ *\n */g, '\n')
    .replace(/ {2,}/g, ' ')
    .replace(/^\s+|\s+$/g, '');
  if (oneLine) x = x.replace(/\n+/g, ' ');
  return x.replace(/\n{2,}/g, '\n');
}

// a text node / inline element run that has nothing but whitespace
const blank = (nodes) => nodes.every((n) => (n.nodeType === 3 ? !n.nodeValue.trim() : !n.textContent.trim() && !n.querySelector?.('img') && n.tagName !== 'IMG'));

export function htmlToBlocks(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const body = prepare(doc);
  const out = [];
  let own = false; // pasting lines copied from one of our notes
  const push = (b) => { out.push({ id: DOC.newId(), ...b }); };

  function para(nodes, ctx) {
    if (!nodes.length || blank(nodes)) return;
    // a lone image is an image block
    const els = nodes.filter((n) => n.nodeType === 1 || n.nodeValue.trim());
    if (els.length === 1 && els[0].nodeType === 1 && (els[0].tagName === 'IMG' || (!els[0].textContent.trim() && els[0].querySelector('img')))) {
      const img = els[0].tagName === 'IMG' ? els[0] : els[0].querySelector('img');
      const s = imgSrc(img);
      if (s) push({ t: 'img', s, a: (img.getAttribute('alt') || '').slice(0, 300) });
      return;
    }
    const wrap = doc.createElement('span');
    for (const n of nodes) wrap.append(n.cloneNode(true));
    const x = inline(wrap);
    if (!x) return;
    if (ctx.quote) for (const line of x.split('\n')) push({ t: 'quote', x: line });
    else push({ t: 'p', x });
  }

  // walk an element's children: runs of inline content become paragraphs, block children recurse
  function walk(el, ctx) {
    let run = [];
    const flush = () => { para(run, ctx); run = []; };
    for (const n of [...el.childNodes]) {
      if (n.nodeType === 3) { run.push(n); continue; }
      if (n.nodeType !== 1) continue;
      if (n.tagName === 'BR' && run.length && n.nextSibling?.tagName === 'BR') { flush(); continue; }
      if (!isBlock(n) && !n.querySelector(BLOCK_SEL)) { run.push(n); continue; }
      flush();
      block(n, ctx);
    }
    flush();
  }

  function list(el, ctx) {
    const ordered = el.tagName === 'OL';
    for (const li of el.children) {
      if (li.tagName !== 'LI') { if (li.tagName === 'UL' || li.tagName === 'OL') list(li, { ...ctx, depth: ctx.depth + 1 }); continue; }
      const nested = [...li.children].filter((c) => c.tagName === 'UL' || c.tagName === 'OL');
      const clone = li.cloneNode(true);
      clone.querySelectorAll(':scope > ul, :scope > ol').forEach((c) => c.remove());
      // a list item can hold paragraphs: join them as lines
      clone.querySelectorAll('p, div').forEach((p) => p.after(doc.createElement('br')));
      const cb = clone.querySelector('input[type=checkbox]');
      let x = inline(clone).replace(/\n+$/, '');
      let todo = !!cb || /^\\?\[[ xX]\\?\]\s/.test(x);
      let done = cb ? cb.hasAttribute('checked') : /^\\?\[[xX]\\?\]/.test(x);
      if (!cb && todo) x = x.replace(/^\\?\[[ xX]\\?\]\s*/, '');
      const n = Math.min(6, ctx.depth);
      push(todo ? { t: 'todo', n, c: done, x } : { t: ordered ? 'ol' : 'li', n, x });
      for (const sub of nested) list(sub, { ...ctx, depth: ctx.depth + 1 });
    }
  }

  function table(el) {
    const rows = [...el.querySelectorAll('tr')].filter((r) => r.closest('table') === el);
    if (!rows.length) return;
    const cells = rows.map((r) => [...r.children].filter((c) => c.tagName === 'TD' || c.tagName === 'TH').map((c) => inline(c, true).replace(/\|/g, '\\|') || ' '));
    const cols = Math.max(...cells.map((r) => r.length));
    if (cols < 1) return;
    const line = (r) => '| ' + Array.from({ length: cols }, (_, i) => r[i] ?? ' ').join(' | ') + ' |';
    push({ t: 'raw', x: [line(cells[0]), '|' + ' --- |'.repeat(cols), ...cells.slice(1).map(line)].join('\n') });
  }

  // lines copied from one of our own notes keep their type, indent and done state
  function ownBlock(el) {
    const t = ([...el.classList].find((c) => c.startsWith('t-')) || 't-p').slice(2);
    const n = Math.min(6, parseInt(el.style.getPropertyValue('--ind'), 10) || 0);
    if (t === 'hr') return push({ t: 'hr' });
    if (t === 'img') {
      const img = el.querySelector('img');
      const s = img && imgSrc(img);
      if (s) push({ t: 'img', s, a: img.getAttribute('alt') || '' });
      return;
    }
    if (t === 'code') {
      const pre = el.querySelector('pre');
      if (pre) push({ t: 'code', l: el.querySelector('.lang-tag')?.textContent || '', x: pre.textContent });
      return;
    }
    if (t === 'raw') return walk(el.querySelector('.rawview') || el, { depth: 0, quote: false });
    const txt = el.querySelector('.txt');
    if (!DOC.TEXTY.has(t) || !txt) return walk(el, { depth: 0, quote: false });
    const x = inline(txt);
    own = true; // our own lines carry their own empty lines: keep them, add none
    if (!x && t !== 'p') return;
    const b = { t, x };
    if (t === 'li' || t === 'ol' || t === 'todo') b.n = n;
    if (t === 'todo') b.c = el.classList.contains('done');
    push(b);
  }

  function block(el, ctx) {
    if (el.classList?.contains('blk') && el.hasAttribute('data-id')) return ownBlock(el);
    const tag = el.tagName;
    if (/^H[1-6]$/.test(tag)) {
      const x = inline(el, true).replace(/^\*\*([\s\S]*)\*\*$/, '$1'); // headings are bold already
      if (x) push({ t: tag === 'H1' ? 'h1' : tag === 'H2' ? 'h2' : 'h3', x });
      return;
    }
    switch (tag) {
      case 'P': case 'DT': case 'SUMMARY': return para([...el.childNodes], ctx);
      case 'UL': case 'OL': return list(el, { ...ctx, depth: ctx.depth || 0 });
      case 'LI': return list({ tagName: 'UL', children: [el] }, { ...ctx, depth: ctx.depth || 0 });
      case 'BLOCKQUOTE': return walk(el, { ...ctx, quote: true });
      case 'HR': return push({ t: 'hr' });
      case 'TABLE': return table(el);
      case 'PRE': {
        const code = el.querySelector('code') || el;
        const cls = (code.className || '') + ' ' + (el.className || '');
        const l = (cls.match(/(?:language|lang)-([\w+#.-]+)/) || [])[1] || '';
        el.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
        const x = el.textContent.replace(/\n$/, '');
        if (x.trim()) push({ t: 'code', l, x });
        return;
      }
      case 'IMG': {
        const s = imgSrc(el);
        if (s) push({ t: 'img', s, a: (el.getAttribute('alt') || '').slice(0, 300) });
        return;
      }
      case 'FIGCAPTION': {
        const x = inline(el, true);
        if (x) push({ t: 'p', x: '_' + x.replace(/^_|_$/g, '') + '_', _cap: true });
        return;
      }
      default: return walk(el, ctx);
    }
  }

  walk(body, { depth: 0, quote: false });
  const kept = own
    ? out.filter((b, i) => b.t !== 'p' || (b.x ?? '').trim() || (i > 0 && i < out.length - 1)) // inner empty lines stay
    : out.filter((b) => b.t === 'hr' || b.t === 'img' || (b.x ?? '').trim());
  if (own) return kept;
  // Space it like the page: an empty line between paragraphs, quotes, lists, code, tables and
  // images (as on Medium, or in markdown), none inside a list or quote, and none around headings,
  // which bring their own space. A caption stays right under its image.
  const res = [];
  for (const b of kept) {
    const a = res[res.length - 1];
    const tight = a && ((LIST.has(a.t) && LIST.has(b.t)) || (a.t === 'quote' && b.t === 'quote'));
    if (a && !tight && !b._cap && !/^h\d$/.test(a.t) && !/^h\d$/.test(b.t)) res.push({ id: DOC.newId(), t: 'p', x: '' });
    delete b._cap;
    res.push(b);
  }
  return res;
}
