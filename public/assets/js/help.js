// The help window (the `help` command, or ? on a page): every keyboard shortcut and every command.
// Shortcuts come from the list in registry.js: each file that handles a key lists it there with shortcut(),
// so a new shortcut shows up here as soon as it is registered. Commands come straight from the command list.
import { CMDS, SHORTCUTS } from './registry.js';
import { h } from './core.js';
import { modal } from './popups.js';

// "ctrl+space / ctrl+k" -> two key combos; "ctrl+k" -> ctrl, k
function keyCaps(keys) {
  const out = [];
  String(keys).split(' / ').forEach((combo, i) => {
    if (i) out.push(h('span', { class: 'help-or' }, ' / '));
    combo.split('+').forEach((k, j) => {
      if (j) out.push(h('span', { class: 'help-plus' }, '+'));
      out.push(h('kbd', null, k));
    });
  });
  return out;
}

const norm = (s) => String(s).toLowerCase().replace(/[-\s]+/g, ''); // "sub-task", "subtask" and "sub task" all match

export function openHelp() {
  const rows = []; // [element, searchable text]
  const body = h('div', { class: 'help' });
  const q = h('input', { class: 'help-q', type: 'search', placeholder: 'filter shortcuts and commands…', 'aria-label': 'filter', autocomplete: 'off', spellcheck: 'false' });
  body.append(q);

  const groups = new Map();
  for (const s of SHORTCUTS) {
    if (!groups.has(s.group)) groups.set(s.group, []);
    groups.get(s.group).push(s);
  }
  const section = (title, items) => {
    const wrap = h('section', { class: 'help-grp' }, h('h3', null, title));
    const els = items.map(([el, text]) => { wrap.append(el); rows.push([el, norm(text), wrap]); return el; });
    body.append(wrap);
    return els;
  };
  // the usual groups first, in this order; a group a future shortcut invents follows them
  const ORDER = ['Everywhere', 'Notes', 'To-do pages', 'Command palette', 'Terminal'];
  const rank = (n) => (ORDER.includes(n) ? ORDER.indexOf(n) : ORDER.length);
  for (const [name, list] of [...groups].sort((a, b) => rank(a[0]) - rank(b[0]))) {
    section(name, list.map((s) => [h('div', { class: 'help-row' }, h('div', { class: 'help-keys' }, ...keyCaps(s.keys)), h('div', { class: 'help-desc' }, s.desc)), `${s.keys} ${s.desc}`]));
  }
  // every command, straight from the command list (aliases shown next to the name)
  const cmds = Object.values(CMDS).filter((c) => !c.alias);
  section('Terminal commands  (press ` or caps lock twice)', cmds.map((c) => {
    const aliases = Object.entries(CMDS).filter(([, x]) => x.alias && x.name === c.name).map(([k]) => k);
    return [h('div', { class: 'help-row' },
      h('div', { class: 'help-keys' }, h('code', null, c.name), c.usage ? h('span', { class: 'help-usage' }, ' ' + c.usage) : null),
      h('div', { class: 'help-desc' }, c.desc, aliases.length ? h('span', { class: 'dim' }, `  (${aliases.join(', ')})`) : null)),
    `${c.name} ${aliases.join(' ')} ${c.usage || ''} ${c.desc}`];
  }));

  q.addEventListener('input', () => {
    const t = norm(q.value);
    for (const [el, text] of rows) el.hidden = !!t && !text.includes(t);
    for (const sec of body.querySelectorAll('.help-grp')) sec.hidden = ![...sec.querySelectorAll('.help-row')].some((r) => !r.hidden);
  });
  modal('Help: keyboard shortcuts and commands', body, { wide: true });
  setTimeout(() => q.focus(), 30);
}
