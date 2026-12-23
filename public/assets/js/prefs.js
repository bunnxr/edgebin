// Display preferences — the terminal commands `caret`, `font` and `theme`: the caret style, the site font and the colour theme.
// Where a choice is kept: this browser (localStorage; the only option for guests), your account (saved on the server,
// follows you to every browser you log in on), or everyone (the site-wide default; only the admin can set it).
// What applies: this browser's own choice, else your account's, else the site-wide one, else the built-in default.

import { $, LS, S, api, h, pad, toast } from './core.js';
import { setBackgrounds } from './background.js';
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
  ['default', 'Default', 'Inter notes, monospace code'],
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
  ['dark', 'Dark', 'neutral grey', '#242424'],
  ['light', 'Paper', 'soft off-white', '#f5f4f0'],
  ['oled', 'OLED black', 'pure black', '#000000'],
];
const LISTS = { caret: CARETS, font: FONTS, theme: THEMES };
const DEFAULTS = { caret: 'smooth', font: 'default', theme: 'dark' };
const NAMES = { caret: 'caret', font: 'font', theme: 'theme' };

let global = {}; // site-wide, set by the admin
let mine = {}; // your account's, when logged in
let admin = false;
try { global = JSON.parse(LS.get('gset', '{}')) || {}; mine = S.token ? JSON.parse(LS.get('mset', '{}')) || {} : {}; admin = !!S.token && LS.get('admin') === '1'; } catch {}

const valid = (k, v) => LISTS[k].some(([x]) => x === v);
// (the theme used to be saved as plain 'theme'; that old choice still counts as this browser's)
export const pref = (k) => [LS.get('set.' + k), k === 'theme' ? LS.get('theme') : '', mine[k], global[k], DEFAULTS[k]].find((v) => v && valid(k, v));
const labelOf = (k, v) => LISTS[k].find(([x]) => x === v)?.[1] || v;

function show(k, v) {
  if (k === 'theme') {
    const root = document.documentElement;
    if (root.dataset.theme && root.dataset.theme !== v) { root.classList.add('theme-fade'); setTimeout(() => root.classList.remove('theme-fade'), 320); }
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
    mine = S.token ? r.mine || {} : {};
    admin = !!S.token && !!r.admin;
    LS.set('gset', JSON.stringify(global));
    LS.set('mset', S.token ? JSON.stringify(mine) : null);
    LS.set('admin', admin ? '1' : null);
    applyPrefs();
    if (S.token) setBackgrounds(r.backgrounds);
  } catch {}
}

// Forget what was saved for the account that just logged out (the site-wide default stays).
export function forgetAccountPrefs() {
  mine = {};
  admin = false;
  LS.set('mset', null);
  LS.set('admin', null);
  applyPrefs();
  setBackgrounds(null);
}

// Back on a tab or app that stayed open: pick up what you changed on another device meanwhile.
let looked = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !S.token || Date.now() - looked < 15000) return;
  looked = Date.now();
  loadGlobalPrefs();
});

// Save a choice. scope: 'local' (this browser), 'user' (your account) or 'everyone' (the admin only).
async function save(k, v, scope, io) {
  const label = labelOf(k, v);
  if (scope === 'local' || !S.token) { // guests can only ever change their own browser
    LS.set('set.' + k, v);
    if (k === 'theme') LS.set('theme', null);
    applyPrefs();
    io.ok(`${NAMES[k]}: ${label} (this browser)`);
    if (!S.token && scope !== 'local') io.dim('log in to keep it on your account');
    return;
  }
  try {
    const r = await api('settings', { method: 'PUT', json: { [k]: v, scope: scope === 'everyone' ? 'everyone' : 'user' } });
    global = r.settings || {};
    mine = r.mine || {};
    LS.set('gset', JSON.stringify(global));
    LS.set('mset', JSON.stringify(mine));
    LS.set('set.' + k, null); // so the new choice shows here too
    if (k === 'theme') LS.set('theme', null);
    applyPrefs();
    io.ok(`${NAMES[k]}: ${label} (${scope === 'everyone' ? 'everyone' : S.user || 'your account'})`);
  } catch (e) {
    applyPrefs();
    io.err(`${NAMES[k]}: ${e.message}`);
  }
}

// Ask where to keep it: 1 = this browser (default), 2 = your account, 3 = everyone (the admin only).
// A guest has no choice to make: it is just this browser.
function askScope(k, v, io) {
  if (!S.token) return save(k, v, 'local', io);
  show(k, v); // preview while you decide
  const row = [h('span', { class: 'dim' }, 'keep it on  '), h('span', { class: 'ok' }, '1'), ' this browser   ', h('span', { class: 'ok' }, '2'), ` ${S.user || 'your account'}`];
  if (admin) row.push('   ', h('span', { class: 'ok' }, '3'), ' everyone');
  io.out(row);
  TERM.ask('keep it on [1]:', async (ans) => {
    const a = ans.trim().toLowerCase();
    if (!a || a === '1' || a.startsWith('t') || a === 'local') return save(k, v, 'local', io);
    if (a === '2' || a === 'me' || (S.user && a === S.user.toLowerCase()) || a === 'account') return save(k, v, 'user', io);
    if (admin && (a === '3' || a.startsWith('e') || a === 'global')) return save(k, v, 'everyone', io);
    applyPrefs();
    io.dim('cancelled');
  }, { secret: false });
}

function listChoices(k, io) {
  const cur = pref(k);
  const local = LS.get('set.' + k) || (k === 'theme' ? LS.get('theme') : '');
  io.out([h('span', { class: 'acc' }, NAMES[k] + 's'), h('span', { class: 'dim' }, `  (now: ${labelOf(k, cur)}${local ? ', this browser' : ''})`)]);
  const w = Math.max(...LISTS[k].map(([, l]) => l.length)) + 2; // descriptions sit just after the longest name
  LISTS[k].forEach(([v, label, desc], i) => {
    const tags = [v === cur ? 'current' : '', S.token && v === mine[k] ? S.user || 'account' : '', v === global[k] ? 'everyone' : ''].filter(Boolean).join(', ');
    io.out([h('span', { class: 'ok' }, pad(String(i + 1).padStart(3), 5)), h('span', { class: v === cur ? 'cmd' : '' }, pad(label, w)), h('span', { class: 'dim' }, desc), tags ? h('span', { class: 'cy' }, `  ← ${tags}`) : '']);
  });
  if (local) io.dim(`     ${NAMES[k]} reset: forget this browser's choice and follow ${S.token ? 'your account' : 'the site default'}`);
}

// `caret` / `font`            list the choices, ask for a number, then ask where to apply it
// `caret block`               skip the list
// `caret block -l` / `-g`     this browser / everyone, no questions
// `caret reset`               forget this browser's choice
async function runSetting(k, args, io) {
  const flags = args.filter((a) => a.startsWith('-'));
  const arg = args.filter((a) => !a.startsWith('-')).join(' ').trim();
  // -l this browser, -u your account, -g everyone (admin)
  const scope = flags.some((f) => /^-(g|-global|-everyone)$/.test(f)) ? 'everyone' : flags.some((f) => /^-(u|-user|-account)$/.test(f)) ? 'user' : flags.some((f) => /^-(l|-local)$/.test(f)) ? 'local' : null;
  if (scope === 'everyone' && !admin) return io.err(`${NAMES[k]}: only the admin can change it for everyone`);
  if (arg === 'reset') {
    LS.set('set.' + k, null);
    if (k === 'theme') LS.set('theme', null);
    applyPrefs();
    return io.ok(`${NAMES[k]}: following the site-wide choice (${labelOf(k, pref(k))})`);
  }
  const pick = (v) => (scope ? save(k, v, scope, io) : askScope(k, v, io));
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
