// Page width: how wide the document column is (header, page head, the note or code). Drag either
// side edge of the page (invisible grips; the pointer changes to ↔) to make it wider or narrower,
// double-click an edge to go back to the default. One width for every page, notes and code alike,
// remembered in this browser only.
// Terminal: `width` shows it · `width 1100` · `width full` · `width reset`.
// (theme.js applies the saved width before the first paint, so pages don't jump.)

import { LS } from './core.js';
import { cmd } from './registry.js';

const DEFAULT = 800;
const MIN = 420;
const root = document.documentElement;

export function applyWidth(v = LS.get('set.width')) {
  if (!v) root.style.removeProperty('--page-w');
  else root.style.setProperty('--page-w', v === 'full' ? '100%' : v + 'px');
  place();
}
const saveWidth = (v) => { LS.set('set.width', v ? String(v) : null); applyWidth(); };
const current = () => LS.get('set.width') || String(DEFAULT);

// ---- the grips: fixed to the left / right edge of <main>
const grips = ['l', 'r'].map((side) => {
  const g = document.createElement('div');
  g.className = 'pagegrip ' + side;
  g.title = 'drag to change the page width · double-click for the default';
  g.addEventListener('pointerdown', (e) => drag(e, side));
  g.addEventListener('dblclick', () => saveWidth(null));
  document.body.append(g);
  return g;
});
function place() {
  const m = document.querySelector('main');
  if (!m) return;
  const r = m.getBoundingClientRect();
  grips[0].style.left = Math.max(0, r.left - 6) + 'px';
  grips[1].style.left = Math.min(innerWidth - 12, r.right - 6) + 'px';
}
addEventListener('resize', place);
new ResizeObserver(place).observe(document.body);

function drag(e, side) {
  if (e.button !== 0) return;
  e.preventDefault();
  const g = e.currentTarget;
  g.setPointerCapture(e.pointerId);
  const m = document.querySelector('main');
  const w0 = m.getBoundingClientRect().width;
  const x0 = e.clientX;
  let w = w0;
  document.body.classList.add('pageresizing');
  const move = (ev) => {
    const d = (ev.clientX - x0) * (side === 'r' ? 2 : -2); // the page is centred: both sides move
    w = Math.round(Math.max(MIN, Math.min(innerWidth, w0 + d)));
    root.style.setProperty('--page-w', w + 'px');
    place();
  };
  const up = () => {
    g.removeEventListener('pointermove', move);
    g.removeEventListener('pointerup', up);
    g.removeEventListener('pointercancel', up);
    document.body.classList.remove('pageresizing');
    saveWidth(w >= innerWidth - 4 ? 'full' : w === DEFAULT ? null : w);
  };
  g.addEventListener('pointermove', move);
  g.addEventListener('pointerup', up);
  g.addEventListener('pointercancel', up);
}

applyWidth();

cmd('width', {
  usage: '[px|full|reset]', prints: true,
  desc: 'page width for this browser (or drag the side edges of the page)',
  run: (args, io) => {
    const a = (args[0] || '').toLowerCase();
    if (!a) {
      io.out(`page width: ${current() === 'full' ? 'full window' : current() + 'px'}${LS.get('set.width') ? '' : ' (default)'}`);
      return io.dim('  width 1100 · width full · width reset, or drag the left or right edge of the page');
    }
    if (a === 'reset' || a === 'default') { saveWidth(null); return io.ok(`page width: ${DEFAULT}px (default)`); }
    if (a === 'full' || a === 'max') { saveWidth('full'); return io.ok('page width: full window'); }
    const n = parseInt(a, 10);
    if (!Number.isFinite(n) || n < MIN) return io.err(`width: a number of pixels (at least ${MIN}), "full" or "reset"`);
    saveWidth(n === DEFAULT ? null : n);
    io.ok(`page width: ${n}px`);
  },
});
