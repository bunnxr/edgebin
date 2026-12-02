// Resizable table columns. Every rendered markdown table (page view, preview, table blocks in a
// note) gets an invisible grip on the right edge of each column: drag it to widen or narrow
// the column, double-click it to go back to automatic widths. The widths are remembered in this
// browser only (localStorage), per page and per table (keyed by its header row).
// A table never gets wider than the page: dragging a border moves width between the two columns
// next to it, and saved widths shrink to fit when the page is narrower (they grow back after).

import { S } from './core.js';

const KEY = 'eb.tw.';
const MIN = 52; // px: room for a short number or word plus the cell padding

const keyOf = (table) => {
  const head = [...(table.rows[0]?.cells || [])].map((c) => c.textContent.trim()).join('|');
  return KEY + (S.slug || '') + '#' + head.slice(0, 200);
};
const load = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };

const avail = (table) => (table.parentElement?.clientWidth || Infinity) - 2; // 2px: the collapsed outer border

// fit wanted widths into the space there is (proportionally smaller when the page is narrower)
function fit(ws, room) {
  const sum = ws.reduce((a, b) => a + b, 0);
  if (sum <= room) return ws;
  const k = room / sum;
  const out = ws.map((w) => Math.max(MIN, Math.floor(w * k)));
  // narrow columns held at MIN can push it over: take the rest from the widest ones
  let over = out.reduce((a, b) => a + b, 0) - room;
  while (over > 0) {
    let i = 0;
    out.forEach((w, j) => { if (w > out[i]) i = j; });
    const cut = Math.min(over, out[i] - MIN);
    if (cut <= 0) break;
    out[i] -= cut;
    over -= cut;
  }
  return out;
}

function setWidths(table, want) {
  let cg = table.querySelector(':scope > colgroup');
  table._ws = want || null;
  const ws = want && fit(want, avail(table));
  if (!ws) {
    cg?.remove();
    table.classList.remove('sized');
    table.style.width = '';
    return;
  }
  if (!cg) {
    cg = document.createElement('colgroup');
    table.prepend(cg);
  }
  while (cg.children.length < ws.length) cg.append(document.createElement('col'));
  ws.forEach((w, i) => { cg.children[i].style.width = w + 'px'; });
  table.style.width = ws.reduce((a, b) => a + b, 0) + 'px';
  table.classList.add('sized');
}

function enhance(table) {
  if (table.dataset.grips) return;
  table.dataset.grips = '1';
  const head = table.rows[0];
  if (!head) return;
  if (table.parentElement) fitter.observe(table.parentElement);
  const k = keyOf(table);
  const saved = load(k);
  if (Array.isArray(saved) && saved.length === head.cells.length) setWidths(table, saved);
  // the grips reach the full height of the table, so any column border can be dragged
  table.addEventListener('pointerenter', () => {
    const hgt = table.offsetHeight + 'px';
    table.querySelectorAll('.colgrip').forEach((x) => { x.style.height = hgt; });
  });
  [...head.cells].forEach((cell, i) => {
    const g = document.createElement('span');
    g.className = 'colgrip';
    g.title = 'drag to resize · double-click to reset';
    g.addEventListener('pointerdown', (e) => start(e, table, i, k));
    g.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      localStorage.removeItem(k);
      setWidths(table, null);
    });
    g.addEventListener('click', (e) => e.stopPropagation());
    cell.append(g);
  });
}

function start(e, table, i, k) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const g = e.currentTarget;
  g.setPointerCapture(e.pointerId);
  // freeze the current widths; the dragged border moves width between its two neighbours
  // (the last column's border grows or shrinks the table, up to the page width)
  const ws = [...table.rows[0].cells].map((c) => Math.round(c.getBoundingClientRect().width));
  setWidths(table, ws);
  const x0 = e.clientX;
  const w0 = ws[i];
  const w1 = ws[i + 1];
  const last = i === ws.length - 1;
  const room = avail(table);
  document.body.classList.add('colresizing');
  const move = (ev) => {
    let d = Math.round(ev.clientX - x0);
    if (last) {
      const others = ws.reduce((a, b) => a + b, 0) - ws[i];
      ws[i] = Math.max(MIN, Math.min(w0 + d, room - others));
    } else {
      d = Math.max(MIN - w0, Math.min(d, w1 - MIN));
      ws[i] = w0 + d;
      ws[i + 1] = w1 - d;
    }
    setWidths(table, ws);
  };
  const up = () => {
    g.removeEventListener('pointermove', move);
    g.removeEventListener('pointerup', up);
    g.removeEventListener('pointercancel', up);
    document.body.classList.remove('colresizing');
    try { localStorage.setItem(k, JSON.stringify(ws)); } catch {}
    // the click that ends a drag must not open the block for editing
    const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    window.addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', eat, { capture: true }), 0);
  };
  g.addEventListener('pointermove', move);
  g.addEventListener('pointerup', up);
  g.addEventListener('pointercancel', up);
}

// page got wider / narrower (window, page width): refit
const fitter = new ResizeObserver((entries) => {
  for (const en of entries) {
    const t = en.target.querySelector(':scope > table');
    if (t?._ws) setWidths(t, t._ws);
  }
});

function scan(node) {
  if (node.nodeType !== 1) return;
  if (node.matches('.tablewrap table')) enhance(node);
  else node.querySelectorAll?.('.tablewrap table').forEach(enhance);
}
new MutationObserver((recs) => {
  for (const r of recs) for (const n of r.addedNodes) scan(n);
}).observe(document.body, { childList: true, subtree: true });
scan(document.body);
