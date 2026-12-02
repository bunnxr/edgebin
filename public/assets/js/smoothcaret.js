// The animated caret for the editors (note text, code, the terminal input). Browsers can't animate
import { top } from './layout.js';
import { $, h } from './core.js';
// their own caret, so we hide it there and draw one that glides between positions and blinks,
// like VS Code's smooth caret. Styles: smooth | block | underline | line | native (browser's own).

let style = 'smooth';
let raf = 0;
let idleT = 0;
let shown = false;
const el = document.createElement('div');
el.className = 'fxcaret smooth';
el.hidden = true;
el.setAttribute('aria-hidden', 'true');
document.body.append(el);

// On touch screens the phone's own caret is kept: it has the drag handles and magnifier, and a
// fixed-position overlay drifts there when the on-screen keyboard scrolls the visual viewport.
const TOUCH = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

export function setCaretStyle(s) {
  style = TOUCH ? 'native' : s || 'smooth';
  el.className = 'fxcaret ' + style;
  document.body.classList.toggle('fxc', style !== 'native');
  moveCaret(true);
}

// Recompute the caret position on the next frame. `jump` skips the glide (scrolling, focus).
export function moveCaret(jump = false) {
  if (jump) el.classList.add('jump');
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(update);
}

function hide() {
  el.hidden = true;
  shown = false;
}

function update() {
  if (style === 'native') return hide();
  const a = document.activeElement;
  let r = null;
  let box = null;
  if (a?.tagName === 'TEXTAREA' && a.closest('.cedin') && !a.readOnly) {
    r = codeRect(a);
    box = a.getBoundingClientRect();
  } else if (a?.isContentEditable && a.closest('.note')) {
    r = noteRect(a);
    box = a.closest('.blocks')?.getBoundingClientRect() || a.getBoundingClientRect();
  } else if (a?.tagName === 'INPUT' && a.closest('.term-in') && a.type !== 'password') {
    r = inputRect(a);
    box = a.getBoundingClientRect();
  }
  if (!r || !document.hasFocus()) return hide();
  // only inside the editor's visible area
  if (r.top + r.h < box.top - 2 || r.top > box.bottom + 2 || r.left < box.left - 4 || r.left > box.right + 4) return hide();
  if (!shown) el.classList.add('jump'); // appear in place, don't slide in from the last spot
  shown = true;
  el.hidden = false;
  const wide = style === 'block' || style === 'underline';
  const w = wide ? Math.max(4, r.cw) : 2;
  const h = style === 'underline' ? 2 : r.h;
  const y = style === 'underline' ? r.top + r.h - 2 : r.top;
  el.style.width = w + 'px';
  el.style.height = h + 'px';
  el.style.transform = `translate(${Math.round(r.left * 2) / 2}px, ${Math.round(y * 2) / 2}px)`;
  // solid while you type or move, blinks once idle (like VS Code)
  el.classList.add('moving');
  clearTimeout(idleT);
  idleT = setTimeout(() => el.classList.remove('moving'), 550);
  requestAnimationFrame(() => el.classList.remove('jump'));
}

// ---- where the caret is

const charRange = (node, a, b) => {
  const r = document.createRange();
  r.setStart(node, a);
  r.setEnd(node, b);
  return r;
};

let measureCtx = null;
function charWidth(fromEl) {
  measureCtx ||= document.createElement('canvas').getContext('2d');
  const cs = getComputedStyle(fromEl);
  measureCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  return measureCtx.measureText('0').width;
}

// Code: the highlighted <pre> under the textarea has exactly the same text and layout, so the
// caret's spot is the position of that character in the <pre>.
function codeRect(ta) {
  const code = ta.parentElement.querySelector('pre.chl code');
  if (!code) return null;
  const pos = ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd;
  const v = ta.value;
  const at = (i) => {
    const w = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let n;
    let left = i;
    while ((n = w.nextNode())) {
      if (left < n.length) return [n, left];
      left -= n.length;
    }
    return null;
  };
  const lh = parseFloat(getComputedStyle(ta).lineHeight) || 21;
  const cw = charWidth(ta);
  // after the last character of a line: right edge of that character
  if ((v[pos] === '\n' || pos >= v.length) && pos > 0 && v[pos - 1] !== '\n') {
    const p = at(pos - 1);
    const rc = p && charRange(p[0], p[1], p[1] + 1).getClientRects()[0];
    if (rc) return { left: rc.right, top: rc.top + (rc.height - lh) / 2, h: lh, cw };
  }
  const p = at(pos); // the character under the caret (the <pre> ends with an extra newline)
  const rc = p && charRange(p[0], p[1], p[1] + 1).getClientRects()[0];
  if (!rc) return null;
  return { left: rc.left, top: rc.top + (rc.height - lh) / 2, h: lh, cw: v[pos] && v[pos] !== '\n' ? rc.width : cw };
}

// Notes: the selection's focus point inside a contenteditable line.
function noteRect(root) {
  const sel = getSelection();
  if (!sel.rangeCount || !root.contains(sel.focusNode)) return null;
  const node = sel.focusNode;
  const off = sel.focusOffset;
  const cs = getComputedStyle(root);
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.6;
  let cw = 0;
  let rc = null;
  if (node.nodeType === 3) {
    if (off < node.length) {
      const c = charRange(node, off, off + 1).getClientRects()[0];
      if (c) { rc = { left: c.left, top: c.top, height: c.height }; cw = c.width; }
    }
    if (!rc && off > 0) {
      const cs2 = charRange(node, off - 1, off).getClientRects();
      const c = cs2[cs2.length - 1];
      if (c) rc = { left: c.right, top: c.top, height: c.height };
    }
  } else {
    const child = node.childNodes[off];
    if (child?.nodeName === 'BR') {
      const c = child.getBoundingClientRect();
      rc = { left: c.left, top: c.top, height: c.height || lh };
    } else if (off > 0 && node.childNodes[off - 1]) {
      const prev = node.childNodes[off - 1];
      const c = prev.nodeType === 1 ? prev.getBoundingClientRect() : charRange(prev, Math.max(0, prev.length - 1), prev.length).getBoundingClientRect();
      if (c.height) rc = { left: c.right, top: c.top, height: c.height };
    }
  }
  if (!rc) {
    const b = root.getBoundingClientRect();
    rc = { left: b.left + parseFloat(cs.paddingLeft || 0), top: b.top + parseFloat(cs.paddingTop || 0), height: lh };
  }
  const h = Math.max(rc.height, parseFloat(cs.fontSize) * 1.2);
  return { left: rc.left, top: rc.top + (rc.height - h) / 2, h, cw: cw || charWidth(root) };
}

// The terminal's one-line input.
function inputRect(inp) {
  const cs = getComputedStyle(inp);
  const before = inp.value.slice(0, inp.selectionEnd ?? inp.value.length);
  measureCtx ||= document.createElement('canvas').getContext('2d');
  measureCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const x = measureCtx.measureText(before).width;
  const ch = inp.value[before.length];
  const b = inp.getBoundingClientRect();
  const h = parseFloat(cs.fontSize) * 1.35;
  return { left: b.left + parseFloat(cs.paddingLeft || 0) + x - inp.scrollLeft, top: b.top + (b.height - h) / 2, h, cw: measureCtx.measureText(ch || '0').width };
}

// ---- follow everything that can move the caret
const on = (t, ev, jump = false) => t.addEventListener(ev, () => moveCaret(jump), true);
on(document, 'selectionchange');
on(document, 'input');
on(document, 'keydown');
on(document, 'keyup');
on(document, 'mouseup');
on(document, 'select');
on(document, 'focusin', true);
on(document, 'focusout', true);
on(window, 'scroll', true);
on(window, 'resize', true);
on(window, 'blur');
on(window, 'focus', true);
document.fonts?.addEventListener?.('loadingdone', () => moveCaret(true));
