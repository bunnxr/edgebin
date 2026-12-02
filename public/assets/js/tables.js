// Resizable table columns. Every rendered markdown table (page view, preview, table blocks in a
// note) gets an invisible grip on the right edge of each column: drag it to widen or narrow
// the column, double-click it to go back to automatic widths. The widths are remembered in this
// browser only (localStorage), per page and per table (keyed by its header row).

import { S } from './core.js';

const KEY = 'eb.tw.';
const MIN = 36;

const keyOf = (table) => {
  const head = [...(table.rows[0]?.cells || [])].map((c) => c.textContent.trim()).join('|');
  return KEY + (S.slug || '') + '#' + head.slice(0, 200);
};
const load = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };

function setWidths(table, ws) {
  let cg = table.querySelector(':scope > colgroup');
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
  // freeze the current widths, then only the dragged column changes
  const ws = [...table.rows[0].cells].map((c) => Math.round(c.getBoundingClientRect().width));
  setWidths(table, ws);
  const x0 = e.clientX;
  const w0 = ws[i];
  document.body.classList.add('colresizing');
  const move = (ev) => {
    ws[i] = Math.max(MIN, Math.round(w0 + ev.clientX - x0));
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

function scan(node) {
  if (node.nodeType !== 1) return;
  if (node.matches('.tablewrap table')) enhance(node);
  else node.querySelectorAll?.('.tablewrap table').forEach(enhance);
}
new MutationObserver((recs) => {
  for (const r of recs) for (const n of r.addedNodes) scan(n);
}).observe(document.body, { childList: true, subtree: true });
scan(document.body);
