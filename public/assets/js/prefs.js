// Display preferences — the terminal commands `caret`, `font` and `theme`: the caret style, the site font and the colour theme.
// Each can be set for just this browser (localStorage) or for everyone (saved on the server via
// /api/settings, logged-in users only). A choice for this browser wins over the site-wide one.

import { $, LS, S, api, h, toast } from './core.js';
import { TERM } from './terminal.js';
import { cmd } from './registry.js';
import { setCaretStyle } from './smoothcaret.js';

export const CARETS = [
  ['smooth', 'Smooth line', 'glides to each new spot and fades, like VS Code'],
  ['block', 'Terminal block', 'a solid block over the character, like a Linux terminal'],
  ['underline', 'Terminal underline', 'an underscore under the character'],
  ['line', 'Line', 'a thin line that jumps and blinks, no glide'],
  ['native', 'Browser default', "the browser's own caret"],
];
export const FONTS = [
  ['default', 'Default', 'serif notes, monospace code'],
  ['inconsolata', 'Inconsolata', 'monospace'],
  ['source-code-pro', 'Source Code Pro', 'monospace'],
  ['ubuntu-mono', 'Ubuntu Mono', 'monospace'],
  ['roboto-mono', 'Roboto Mono', 'monospace'],
  ['open-sans', 'Open Sans', 'sans-serif'],
];
// Colour themes. To add one: add a line here (and its id to ALLOWED.theme in src/settings.js), then a
// [data-theme='<id>'] block in app.css with the variables (and the --c-* code colours). 'bar' is the browser's
// address-bar colour on phones and in the installed window (should equal the theme's --bg).
export const THEMES = [
  ['dark', 'Dark', 'neutral dark grey, the default', '#242424'],
  ['light', 'Paper', 'soft off-white paper, charcoal ink, ink-blue accent', '#f5f4f0'],
  ['oled', 'OLED black', 'pure black, saves battery on OLED screens', '#000000'],
];
const LISTS = { caret: CARETS, font: FONTS, theme: THEMES };
const DEFAULTS = { caret: 'smooth', font: 'default', theme: 'dark' };
const NAMES = { caret: 'caret', font: 'font', theme: 'theme' };

let global = {};
try { global = JSON.parse(LS.get('gset', '{}')) || {}; } catch {}

const valid = (k, v) => LISTS[k].some(([x]) => x === v);
// (the theme used to be saved as plain 'theme'; that old choice still counts as this browser's)
export const pref = (k) => [LS.get('set.' + k), k === 'theme' ? LS.get('theme') : '', global[k], DEFAULTS[k]].find((v) => v && valid(k, v));
const labelOf = (k, v) => LISTS[k].find(([x]) => x === v)?.[1] || v;

function show(k, v) {
  if (k === 'theme') {
    document.documentElement.dataset.theme = v;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEMES.find(([x]) => x === v)?.[3] || '#242424');
  } else if (k === 'font') {
    if (v === 'default') delete document.documentElement.dataset.font;
    else document.documentElement.dataset.font = v;
  } else setCaretStyle(v);
}

export function applyPrefs() {
  show('theme', pref('theme'));
  show('font', pref('font'));
  show('caret', pref('caret'));
}

// the site-wide choice may have changed since this browser last looked
export async function loadGlobalPrefs() {
  try {
    const r = await api('settings');
    global = r.settings || {};
    LS.set('gset', JSON.stringify(global));
    applyPrefs();
  } catch {}
}

// Save a choice for this browser or for everyone (the server; logged-in users only).
async function save(k, v, everyone, io) {
  const label = labelOf(k, v);
  if (!everyone) {
    LS.set('set.' + k, v);
    if (k === 'theme') LS.set('theme', null);
    applyPrefs();
    return io.ok(`${NAMES[k]}: ${label} (this browser)`);
  }
  if (!S.token) {
    applyPrefs();
    return io.err(`${NAMES[k]}: log in first to change it for everyone (or choose 1 for this browser)`);
  }
  try {
    const r = await api('settings', { method: 'PUT', json: { [k]: v } });
    global = r.settings || {};
    LS.set('gset', JSON.stringify(global));
    LS.set('set.' + k, null); // so the new site-wide choice shows here too
    if (k === 'theme') LS.set('theme', null);
    applyPrefs();
    io.ok(`${NAMES[k]}: ${label} (everyone)`);
  } catch (e) {
    applyPrefs();
    io.err(`${NAMES[k]}: ${e.message}`);
  }
}

// Ask where to apply it: 1 = this browser (default), 2 = everyone.
function askScope(k, v, io) {
  show(k, v); // preview while you decide
  io.out([h('span', { class: 'dim' }, 'apply to  '), h('span', { class: 'ok' }, '1'), ' this browser   ', h('span', { class: 'ok' }, '2'), ' everyone' + (S.token ? '' : ' (needs login)')]);
  TERM.ask('apply to [1]:', async (ans) => {
    const a = ans.trim().toLowerCase();
    if (!a || a === '1' || a.startsWith('t') || a === 'local') return save(k, v, false, io);
    if (a === '2' || a.startsWith('e') || a === 'global') return save(k, v, true, io);
    applyPrefs();
    io.dim('cancelled');
  }, { secret: false });
}

function listChoices(k, io) {
  const cur = pref(k);
  const local = LS.get('set.' + k) || (k === 'theme' ? LS.get('theme') : '');
  io.out([h('span', { class: 'acc' }, NAMES[k] + 's'), h('span', { class: 'dim' }, `  (now: ${labelOf(k, cur)}${local ? ', this browser' : ''})`)]);
  LISTS[k].forEach(([v, label, desc], i) => {
    const tags = [v === cur ? 'current' : '', v === global[k] ? 'everyone' : ''].filter(Boolean).join(', ');
    io.out([h('span', { class: 'ok' }, String(i + 1).padStart(3) + '  '), h('span', { class: v === cur ? 'cmd' : '' }, label.padEnd(20)), h('span', { class: 'dim' }, desc), tags ? h('span', { class: 'cy' }, `  ← ${tags}`) : '']);
  });
  if (local) io.dim(`     ${NAMES[k]} reset: forget this browser's choice and follow the site-wide one`);
}

// `caret` / `font`            list the choices, ask for a number, then ask where to apply it
// `caret block`               skip the list
// `caret block -l` / `-g`     this browser / everyone, no questions
// `caret reset`               forget this browser's choice
async function runSetting(k, args, io) {
  const flags = args.filter((a) => a.startsWith('-'));
  const arg = args.filter((a) => !a.startsWith('-')).join(' ').trim();
  const scope = flags.some((f) => /^-(g|-global|-everyone)$/.test(f)) ? 'everyone' : flags.some((f) => /^-(l|-local)$/.test(f)) ? 'local' : null;
  if (arg === 'reset') {
    LS.set('set.' + k, null);
    if (k === 'theme') LS.set('theme', null);
    applyPrefs();
    return io.ok(`${NAMES[k]}: following the site-wide choice (${labelOf(k, pref(k))})`);
  }
  const pick = (v) => (scope ? save(k, v, scope === 'everyone', io) : askScope(k, v, io));
  if (arg) {
    const n = Number(arg);
    const v = Number.isInteger(n) && LISTS[k][n - 1] ? LISTS[k][n - 1][0] : LISTS[k].find(([x, label]) => x === arg.toLowerCase() || label.toLowerCase() === arg.toLowerCase())?.[0];
    if (!v) return io.err(`unknown ${NAMES[k]}: ${arg}. Try: ${LISTS[k].map(([x]) => x).join(', ')}`);
    return pick(v);
  }
  listChoices(k, io);
  TERM.ask(`pick 1-${LISTS[k].length}:`, (ans) => {
    const a = ans.trim();
    if (!a) return io.dim('unchanged');
    const n = Number(a);
    const v = Number.isInteger(n) && LISTS[k][n - 1] ? LISTS[k][n - 1][0] : LISTS[k].find(([x, label]) => x === a.toLowerCase() || label.toLowerCase() === a.toLowerCase())?.[0];
    if (!v) return io.err(`no such ${NAMES[k]}: ${a}`);
    pick(v);
  }, { secret: false });
}

cmd('caret', {
  usage: '[style] [-l|-g]', prints: true,
  desc: 'change the caret: smooth line, terminal block, underline, line, browser',
  run: (args, io) => runSetting('caret', args, io),
});
cmd('theme themes', {
  usage: '[name] [-l|-g]', prints: true, pal: true,
  desc: 'change the colour theme: Dark, Paper (light), OLED black',
  run: (args, io) => runSetting('theme', args, io),
});
cmd('font fonts', {
  usage: '[name] [-l|-g]', prints: true,
  desc: 'change the site font: Inconsolata, Source Code Pro, Ubuntu Mono, Roboto Mono, Open Sans',
  run: (args, io) => runSetting('font', args, io),
});
