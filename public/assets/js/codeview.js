// The coloured text behind the code editor's textarea (code.js), made to stay fast for very long scripts:
//   * colours come from a background worker (colourLines in lang.js); until they arrive the text is plain
//   * while you type, the old colours stay and only the typed characters are put into them (patchLine), so nothing flickers
//   * lines are kept in blocks of up to 40; only blocks that changed are redrawn
//   * in a long file, blocks far from the screen hold plain text (no colour spans) and are skipped by the browser's layout
import { colourLines, colouredAlready } from './lang.js';
import { h } from './core.js';

const BLOCK = 40;
const BIG = 400; // lines
const esc = (s) => MD.esc(s);
const plainHtml = (s) => s.replace(/<[^>]*>/g, '');

// one line of coloured HTML with `cut` characters at `at` replaced by the text `ins`, which takes the colour of what is before it
export function patchLine(html, at, cut, ins) {
  const re = /<[^>]*>|&[^;]*;|[^<&]/g;
  let out = at ? '' : esc(ins);
  let n = 0; // characters passed
  let m;
  while ((m = re.exec(html))) {
    if (m[0].length > 1 && m[0][0] === '<') { out += m[0]; continue; }
    if (n < at || n >= at + cut) out += m[0];
    if (++n === at) out += esc(ins);
  }
  return out;
}

export function codeLayer(code, box) {
  let text = []; // the lines on screen
  let blocks = []; // { n, L: coloured html lines, el, hot: its colours are drawn }
  let lang = '';
  let asked = null; // the text the worker is busy with
  let gone = false;
  const near = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) heat(e.target._b); }, { rootMargin: '1200px 0px' });

  function heat(b) {
    near.unobserve(b.el);
    if (b.hot) return;
    b.hot = true;
    b.el.innerHTML = b.L.join('\n') + '\n';
  }
  function block(L, hot) {
    const b = { n: L.length, L, hot, el: h('span', { class: 'cblk' }) };
    b.el.innerHTML = (hot ? L.join('\n') : plainHtml(L.join('\n'))) + '\n';
    b.el._b = b;
    if (!hot) near.observe(b.el);
    return b;
  }

  // lines from..to (as they were) become the html lines `L`
  function splice(from, to, L) {
    let a = 0;
    let at = 0;
    while (a < blocks.length - 1 && at + blocks[a].n <= from) at += blocks[a++].n;
    let z = a;
    let end = at;
    while (z < blocks.length && (end < to || z === a)) end += blocks[z++].n;
    const old = blocks.slice(a, z);
    const all = old.flatMap((b) => b.L);
    const mid = [...all.slice(0, from - at), ...L, ...all.slice(to - at)];
    if (old.length === 1 && mid.length === old[0].n) { old[0].L = mid; if (old[0].hot) old[0].el.innerHTML = mid.join('\n') + '\n'; else old[0].el.innerHTML = plainHtml(mid.join('\n')) + '\n'; return; }
    const hot = text.length < BIG || (old.some((b) => b.hot) && mid.length < 200);
    const fresh = [];
    for (let i = 0; i < mid.length; i += BLOCK) fresh.push(block(mid.slice(i, i + BLOCK), hot));
    const before = blocks[z]?.el || null;
    for (const b of old) { near.unobserve(b.el); b.el.remove(); }
    code.insertBefore(fragment(fresh), before);
    blocks.splice(a, z - a, ...fresh);
  }
  const fragment = (list) => { const f = document.createDocumentFragment(); for (const b of list) f.append(b.el); return f; };

  // the same lines, newly coloured
  function recolour(L) {
    let at = 0;
    for (const b of blocks) {
      const now = L.slice(at, at + b.n);
      at += b.n;
      if (now.every((l, i) => l === b.L[i])) continue;
      b.L = now;
      if (b.hot) b.el.innerHTML = now.join('\n') + '\n';
    }
  }

  function ask() {
    if (asked !== null || gone) return; // one at a time; the answer checks whether the text moved on
    const t = text.join('\n');
    asked = t;
    const l = lang;
    colourLines(t, l).then((L) => {
      asked = null;
      if (gone) return;
      if (l !== lang || t.length !== length() || t !== text.join('\n')) return ask();
      if (L) recolour(L);
    });
  }
  const length = () => text.reduce((n, l) => n + l.length + 1, -1);

  return {
    // show `next` (all the lines); returns whether the number of lines changed
    set(next, nextLang) {
      const was = text;
      if (nextLang !== lang || !blocks.length) {
        lang = nextLang;
        text = next;
        for (const b of blocks) near.unobserve(b.el);
        const L = colouredAlready(next.join('\n'), lang);
        const lines = L || next.map(esc);
        blocks = [];
        for (let i = 0; i < lines.length; i += BLOCK) blocks.push(block(lines.slice(i, i + BLOCK), next.length < BIG));
        code.replaceChildren(fragment(blocks));
        box.classList.toggle('big', next.length >= BIG);
        if (!L) ask();
        return true;
      }
      let a = 0;
      const min = Math.min(was.length, next.length);
      while (a < min && was[a] === next[a]) a++;
      if (a === was.length && a === next.length) return false;
      let tail = 0;
      while (tail < min - a && was[was.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
      const from = a;
      const to = was.length - tail;
      const fresh = next.slice(from, next.length - tail);
      text = next;
      if (to - from === 1 && fresh.length === 1) {
        const x = was[from];
        const y = fresh[0];
        let p = 0;
        const m = Math.min(x.length, y.length);
        while (p < m && x[p] === y[p]) p++;
        let s = 0;
        while (s < m - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
        let k = 0;
        let at = 0;
        while (at + blocks[k].n <= from) at += blocks[k++].n;
        splice(from, to, [patchLine(blocks[k].L[from - at], p, x.length - p - s, y.slice(p, y.length - s))]);
      } else splice(from, to, fresh.map(esc));
      box.classList.toggle('big', next.length >= BIG);
      ask();
      return was.length !== next.length;
    },
    // every block gets its exact height: `lh` is one row (0: not known yet), `tops` the row each line starts on (word wrap) or null
    sizes(lh, tops) {
      let at = 0;
      for (const b of blocks) {
        const px = lh ? (tops ? tops[at + b.n] - tops[at] : b.n) * lh : 0;
        at += b.n;
        if (px !== b.px) b.el.style.height = (b.px = px) ? px + 'px' : '';
      }
    },
    destroy() { gone = true; near.disconnect(); },
  };
}

// where the character at `pos` sits in the coloured text: [text node, offset] (the caret, smoothcaret.js)
export function charAt(code, text, pos) {
  let line = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < pos; i = text.indexOf('\n', i + 1)) line++;
  let el = code.firstElementChild;
  let first = 0;
  while (el?._b && first + el._b.n <= line) { first += el._b.n; el = el.nextElementSibling; }
  if (!el) return null;
  let start = 0; // where this block's first line begins in the text
  let i = pos;
  for (let k = line; k >= first; k--) { const nl = i > 0 ? text.lastIndexOf('\n', i - 1) : -1; start = nl + 1; i = nl; if (nl < 0) break; }
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = pos - start;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (left < n.length) return [n, left];
    left -= n.length;
  }
  return null;
}
