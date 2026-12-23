// Word wrap in the code editor (code.js): how many rows each line takes, so line numbers, block heights and scrolling are exact
// without the browser laying out the whole script. The font is monospaced, so a plain line that fits the width is one row;
// only longer lines (and ones with tabs, emoji and so on) are measured, once each, all together.
import { h } from './core.js';

export function wrapRows(inner) {
  let width = 0;
  let cols = 0; // characters that fit in a row
  let cw = 0;
  const long = new Map(); // plain line -> rows, good for as long as `cols` stays the same
  const odd = new Map(); // line with other characters -> rows, good for this exact width

  // the lines -> tops: tops[i] is the row line i starts on, tops[number of lines] is how many rows there are
  return {
    // the font changed or arrived
    forget() { cw = 0; },
    tops(L, w, lh) {
      if (!cw) {
        const p = h('pre', { class: 'chl probe' }, '0'.repeat(100));
        p.style.whiteSpace = 'pre';
        inner.append(p);
        const r = document.createRange();
        r.selectNodeContents(p);
        cw = r.getBoundingClientRect().width / 100 || 8;
        p.remove();
        width = 0;
        long.clear();
      }
      if (w !== width) {
        width = w;
        odd.clear();
        const c = Math.floor(w / cw + 0.001);
        if (c !== cols) { cols = c; long.clear(); }
      }
      if (long.size + odd.size > 20000) { long.clear(); odd.clear(); }
      const rows = new Array(L.length);
      const ask = new Map(); // line -> its map
      for (let i = 0; i < L.length; i++) {
        const s = L[i];
        const map = /[^ -~]/.test(s) ? odd : s.length > cols ? long : null;
        rows[i] = map ? map.get(s) || 0 : 1;
        if (!rows[i]) ask.set(s, map);
      }
      if (ask.size) {
        const p = h('pre', { class: 'chl probe' });
        const els = [...ask.keys()].map((s) => h('div', null, s));
        p.append(...els);
        inner.append(p);
        els.forEach((el) => { const s = el.textContent; ask.get(s).set(s, Math.max(1, Math.round(el.getBoundingClientRect().height / lh))); });
        p.remove();
        for (let i = 0; i < L.length; i++) if (!rows[i]) rows[i] = ask.get(L[i]).get(L[i]);
      }
      const tops = new Array(L.length + 1);
      tops[0] = 0;
      for (let i = 0; i < L.length; i++) tops[i + 1] = tops[i] + rows[i];
      return tops;
    },
  };
}
