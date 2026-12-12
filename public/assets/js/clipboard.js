// Copy and paste for notes. A copy puts three versions of the selection on the clipboard:
//   * edgebin's own (every block with its type, checkbox, indent, code language, links, images),
//     so pasting into edgebin gives back exactly what was copied
//   * HTML with headings, bold, links, lists and tables, for Docs, Notion, mail…
//   * markdown as plain text, for plain-text apps
// The edgebin version travels as a custom clipboard type and, for browsers that drop custom
// types, inside the HTML as a data attribute.

import * as DOC from '../doc.js';
import { toInline } from './caret.js';

const MIME = 'application/x-edgebin+json';
const ATTR = 'data-edgebin';

// an empty paragraph, or a line the selection only touched at its very edge
const isEmptyP = (b) => (b.t === 'p' || (b._part && DOC.TEXTY.has(b.t))) && !String(b.x ?? '').trim();

// The part of `range` that falls inside `el`, as a range.
// (collapsed when the selection only touches the edge of el)
function clip(range, el) {
  const r = document.createRange();
  r.selectNodeContents(el);
  let cut = false;
  if (range.compareBoundaryPoints(Range.START_TO_START, r) > 0) { r.setStart(range.startContainer, range.startOffset); cut = true; }
  if (range.compareBoundaryPoints(Range.END_TO_END, r) < 0) { r.setEnd(range.endContainer, range.endOffset); cut = true; }
  return { r, cut };
}
const inlineOf = (r) => {
  const div = document.createElement('div');
  div.append(r.cloneContents());
  return toInline(div).replace(/\n+$/, '');
};

// The blocks a selection covers. The first and last lines keep only their selected part.
// inline: the selection is inside one line of text (it pastes into the line, not as new lines).
export function selectedBlocks(list, byId, txtOf, range) {
  const els = [...list.querySelectorAll(':scope > .blk')].filter((el) => range.intersectsNode(el));
  const out = [];
  for (const el of els) {
    const b = byId.get(el.dataset.id);
    if (!b) continue;
    const nb = { ...b };
    delete nb.id;
    delete nb._up;
    const txt = txtOf(el);
    const { r, cut: partial } = txt ? clip(range, txt) : {};
    if (txt && partial) {
      if (DOC.TEXTY.has(b.t)) { nb.x = inlineOf(r); nb._part = true; }
      else if (b.t === 'code' || b.t === 'raw') nb.x = r.toString();
    }
    if (nb.t === 'img' && String(nb.s || '').startsWith('blob:')) continue; // still uploading
    out.push(nb);
  }
  while (out.length && isEmptyP(out[0])) out.shift();
  while (out.length && isEmptyP(out[out.length - 1])) out.pop();
  for (const b of out) delete b._part;
  const one = els.length === 1 && out.length === 1 && DOC.TEXTY.has(out[0].t);
  const txt = one && txtOf(els[0]);
  const inline = !!(txt && txt.contains(range.startContainer) && txt.contains(range.endContainer));
  return { blocks: out, inline };
}

// Links and images inside the copy point at this site, so they still work after pasting elsewhere.
const absolute = (html) => html.replace(/(href|src)="\/(?!\/)/g, `$1="${location.origin}/`);
const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

export function writeClipboard(dt, { blocks, inline }, plainSelection) {
  if (!dt || !blocks.length) return false;
  const md = inline ? blocks[0].x : DOC.serializeNote(blocks);
  const plain = inline ? plainSelection : md;
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const body = window.MD ? (inline ? MD.inline(md) : MD.render(md)) : '<pre>' + esc(md) + '</pre>';
  const payload = JSON.stringify({ v: 1, inline, origin: location.origin, blocks });
  dt.setData('text/plain', plain);
  dt.setData('text/html', `<div ${ATTR}="${escAttr(encodeURIComponent(payload))}">${absolute(body)}</div>`);
  try { dt.setData(MIME, payload); } catch {}
  return true;
}

// edgebin's own version of what's on the clipboard, or null. Blocks get new ids.
export function readClipboard(dt) {
  if (!dt) return null;
  let raw = '';
  try { raw = dt.getData(MIME); } catch {}
  if (!raw) {
    const m = (dt.getData('text/html') || '').match(new RegExp(`${ATTR}="([^"]+)"`));
    if (m) {
      try { raw = decodeURIComponent(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')); } catch {}
    }
  }
  if (!raw) return null;
  let p;
  try { p = JSON.parse(raw); } catch { return null; }
  if (!p || !Array.isArray(p.blocks) || !p.blocks.length) return null;
  const sameSite = !p.origin || p.origin === location.origin;
  const blocks = p.blocks.slice(0, 5000).map((b) => {
    const nb = DOC.cleanBlock({ ...b, id: undefined });
    // an image from another edgebin keeps working through its full address
    if (nb && nb.t === 'img' && !sameSite && /^\/(?!\/)/.test(nb.s)) nb.s = p.origin + nb.s;
    return nb;
  }).filter(Boolean);
  if (!blocks.length) return null;
  return { blocks, inline: !!p.inline && blocks.length === 1 && DOC.TEXTY.has(blocks[0].t) };
}

