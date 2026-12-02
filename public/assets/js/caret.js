// Caret and selection helpers, DOM <-> inline markdown for note blocks, and the formatting commands used by the right-click menu.
import * as DOC from '../doc.js';
import { $, S } from './core.js';
import { pad } from './cmd-pages.js';

export const PLAIN = (() => {
  const d = document.createElement('div');
  try { d.contentEditable = 'plaintext-only'; } catch { return 'true'; }
  return d.contentEditable === 'plaintext-only' ? 'plaintext-only' : 'true';
})();
export function caretOffset(root) {
  const sel = getSelection();
  if (!sel.rangeCount) return 0;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer)) return 0;
  const pre = document.createRange();
  pre.selectNodeContents(root);
  pre.setEnd(r.startContainer, r.startOffset);
  return pre.toString().length;
}
export function setCaret(root, off) {
  const sel = getSelection();
  const r = document.createRange();
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let left = off;
  let n;
  while ((n = w.nextNode())) {
    if (left <= n.length) {
      r.setStart(n, left);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      return;
    }
    left -= n.length;
  }
  r.selectNodeContents(root);
  r.collapse(off <= 0);
  sel.removeAllRanges();
  sel.addRange(r);
}
export const collapsed = () => { const s = getSelection(); return s.rangeCount > 0 && s.isCollapsed; };
export const atStart = (root) => collapsed() && caretOffset(root) === 0;
export const atEnd = (root) => collapsed() && caretOffset(root) >= root.textContent.length;
export function caretRect() {
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  const r = sel.getRangeAt(0).cloneRange();
  r.collapse(true);
  return r.getClientRects()[0] || null;
}
export function lineHeight(el) {
  const v = parseFloat(getComputedStyle(el).lineHeight);
  return Number.isFinite(v) ? v : 24;
}
export function onFirstLine(el) {
  const rc = caretRect();
  if (!rc) return true;
  return rc.top - el.getBoundingClientRect().top < lineHeight(el) * 0.8;
}
export function onLastLine(el) {
  const rc = caretRect();
  if (!rc) return true;
  return el.getBoundingClientRect().bottom - rc.bottom < lineHeight(el) * 0.8;
}
export function insertText(el, text) {
  el.focus();
  if (document.execCommand('insertText', false, text)) return; // keeps undo, fires input
  if (el.setRangeText) {
    el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
export const safeSrc = (u) => (/^(https?:\/\/|\/(?!\/)|blob:)/i.test(String(u || '')) ? u : '');

// DOM (inside a note block) -> inline markdown. Only the formatting the menu can make is kept.
export function codeSpan(t) {
  if (!t) return '';
  const ticks = (t.match(/`+/g) || []).reduce((a, r) => Math.max(a, r.length), 0);
  const f = '`'.repeat(ticks + 1);
  const pad = t.startsWith('`') || t.endsWith('`') ? ' ' : '';
  return f + pad + t + pad + f;
}
export const wrapMark = (s, mk) => {
  const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
  return m[2] ? m[1] + mk + m[2] + mk + m[3] : s;
};
export function toInline(node) {
  let out = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) {
      out += DOC.escInline(n.nodeValue.replace(/ /g, ' ').replace(/​/g, ''));
      continue;
    }
    if (n.nodeType !== 1 || n.classList.contains('peer-tag')) continue;
    const tag = n.tagName;
    if (tag === 'BR') { out += '\n'; continue; }
    if (tag === 'IMG') {
      const src = safeSrc(n.getAttribute('src'));
      if (src && !src.startsWith('blob:')) out += `![${(n.getAttribute('alt') || '').replace(/[[\]]/g, '')}](${src})`;
      continue;
    }
    if (tag === 'CODE') { out += codeSpan(n.textContent); continue; }
    if (tag === 'A') {
      const href = n.getAttribute('href') || '';
      if (n.dataset.wiki) out += n.textContent === n.dataset.wiki ? `[[${n.dataset.wiki}]]` : `[[${n.dataset.wiki}|${n.textContent}]]`;
      else if (n.textContent === href) out += href;
      else {
        const label = toInline(n);
        out += label ? `[${label}](${href.replace(/[\s()]/g, encodeURIComponent)})` : '';
      }
      continue;
    }
    let inner = toInline(n);
    if (tag === 'DIV' || tag === 'P') {
      out += (out && !out.endsWith('\n') ? '\n' : '') + inner;
      continue;
    }
    const st = n.style || {};
    const deco = (st.textDecorationLine || st.textDecoration || '') + '';
    if (tag === 'B' || tag === 'STRONG' || /^(bold|[6-9]00)$/.test(st.fontWeight)) inner = wrapMark(inner, '**');
    if (tag === 'I' || tag === 'EM' || st.fontStyle === 'italic') inner = wrapMark(inner, '_');
    if (tag === 'U' || /underline/.test(deco)) inner = wrapMark(inner, '++');
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || /line-through/.test(deco)) inner = wrapMark(inner, '~~');
    if (tag === 'MARK') inner = wrapMark(inner, '==');
    if (tag === 'SUP') inner = wrapMark(inner, '^');
    out += inner;
  }
  return out;
}
export const inlineHtml = (x) => (window.MD ? MD.inline(x || '') : MD.esc(x || ''));
export const preText = (pre) => (pre.querySelector('br,div') ? pre.innerText : pre.textContent);
