// Find in this page (ctrl+f): a small bar that highlights every match in the page's text, with
// enter / shift+enter to step through them. The search across all pages is the `grep` command.
import { h } from './core.js';

let bar = null;
let ranges = [];
let cur = 0;
const canHighlight = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined';

function collect(q) {
  const out = [];
  if (!q) return out;
  const root = document.querySelector('#view') || document.body;
  const needle = q.toLowerCase();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('.qadd, .todo-hint, script, style') || !n.nodeValue.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.nodeValue.toLowerCase();
    for (let i = t.indexOf(needle); i >= 0 && out.length < 2000; i = t.indexOf(needle, i + needle.length)) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + needle.length);
      out.push(r);
    }
  }
  return out;
}

function paint(scroll = true) {
  if (canHighlight) {
    CSS.highlights.set('find', new Highlight(...ranges));
    if (ranges[cur]) CSS.highlights.set('find-cur', new Highlight(ranges[cur])); else CSS.highlights.delete('find-cur');
  }
  const count = bar.querySelector('.fb-n');
  count.textContent = ranges.length ? `${cur + 1} / ${ranges.length}` : bar.querySelector('input').value ? 'no matches' : '';
  if (scroll && ranges[cur]) ranges[cur].startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
function run(scroll = true) {
  ranges = collect(bar.querySelector('input').value);
  cur = 0;
  paint(scroll);
}
const step = (d) => { if (!ranges.length) return; cur = (cur + d + ranges.length) % ranges.length; paint(); };

export function closeFind() {
  if (!bar) return;
  bar.remove();
  bar = null;
  ranges = [];
  if (canHighlight) { CSS.highlights.delete('find'); CSS.highlights.delete('find-cur'); }
}
export const findOpen = () => !!bar;

export function openFind() {
  if (bar) { const i = bar.querySelector('input'); i.focus(); i.select(); return; }
  const input = h('input', { type: 'text', placeholder: 'find in this page', 'aria-label': 'find in this page', autocomplete: 'off', spellcheck: 'false' });
  bar = h('div', { class: 'findbar', role: 'search' }, input, h('span', { class: 'fb-n dim' }),
    h('button', { title: 'previous (shift+enter)', 'aria-label': 'previous', onclick: () => step(-1) }, '↑'),
    h('button', { title: 'next (enter)', 'aria-label': 'next', onclick: () => step(1) }, '↓'),
    h('button', { title: 'close (esc)', 'aria-label': 'close', onclick: closeFind }, '×'));
  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 80); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); }
    else if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
  });
  document.body.append(bar);
  const sel = getSelection().toString().trim();
  if (sel && sel.length < 80 && !sel.includes('\n')) { input.value = sel; run(false); }
  input.focus();
  input.select();
}
