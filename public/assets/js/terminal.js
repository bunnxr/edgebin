// The terminal (`): input, history, tab completion, password prompt, and cmd() to register commands.
import { CARETS, FONTS } from './prefs.js';
import { BACKGROUND_IDS } from './background.js';
import { $, LS, S, getPages, h } from './core.js';
import { LANG_OPTS } from './lang.js';
import { updateStatus } from './status.js';
import { CMDS, cmd, shortcut } from './registry.js';

export const TERM = (() => {
  let root, out, input, ps1;
  let hist = [];
  try { hist = JSON.parse(LS.get('hist', '[]')) || []; } catch {}
  let hi = hist.length;
  let pending = null; // a question waiting for its answer (login token, a choice…)
  let greeted = false;

  function build() {
    out = h('div', { class: 'term-out' });
    ps1 = h('span', { class: 'ps1' });
    input = h('input', { spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', 'aria-label': 'terminal' });
    root = h('section', { class: 'term', hidden: true },
      h('div', { class: 'term-bar' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), h('span', null, `${S.site} · sh`), h('button', { class: 'x', onclick: close }, 'esc ×')),
      out, h('div', { class: 'term-in' }, ps1, input));
    root.addEventListener('mousedown', (e) => { if (e.target === out || e.target === root) setTimeout(() => { if (!getSelection().toString()) input.focus(); }); });
    document.body.append(root);
    input.addEventListener('keydown', onKey);
  }
  function setPs1() {
    if (!ps1) return;
    if (pending) { ps1.replaceChildren(h('span', { class: 'd' }, pending.label)); return; }
    const who = S.user || (S.token ? 'root' : 'guest');
    ps1.replaceChildren(h('span', { class: 'u' + (S.token ? '' : ' g') }, who), '@', h('span', { class: 'h' }, S.site), ':', h('span', { class: 'd' }, S.cwd ? '~/' + S.cwd + '/' : '~/' + S.slug), S.token ? '#' : '$');
  }
  function open(focus = true) {
    if (!root) build();
    root.hidden = false;
    setPs1();
    if (!greeted) {
      greeted = true;
      const who = S.user || (S.token ? 'root' : '');
      print([h('span', { class: 'acc' }, S.site), h('span', { class: 'dim' }, who ? `: hi ${who}. Type ` : ': type '), h('span', { class: 'ok' }, 'help'), h('span', { class: 'dim' }, ' for commands, tab to complete, esc to close')]);
      getPages();
    }
    if (focus) input.focus();
    updateStatus();
  }
  function close() {
    if (!root) return;
    root.hidden = true;
    pending = null;
    input.type = 'text';
    input.blur();
    updateStatus();
  }
  const isOpen = () => !!root && !root.hidden;
  const toggle = () => (isOpen() ? close() : open());

  function print(content, cls = '') {
    if (!root) build();
    if (root.hidden) open(false);
    const ln = h('div', { class: 'ln' + (cls ? ' ' + cls : '') });
    if (Array.isArray(content)) ln.append(...content.map((c) => (c && c.nodeType ? c : document.createTextNode(String(c ?? '')))));
    else if (content && content.nodeType) ln.append(content);
    else ln.textContent = String(content ?? '');
    out.append(ln);
    out.scrollTop = out.scrollHeight;
    return ln;
  }
  const io = {
    out: (x, cls) => print(x, cls),
    err: (x) => print(x, 'err'),
    ok: (x) => print(x, 'ok'),
    dim: (x) => print(x, 'dim'),
    link: (label, fn, cls = 'click') => h('span', { class: cls, onclick: fn }, label),
  };

  function tokenize(line) {
    const args = [];
    let cur = '';
    let q = null;
    let has = false;
    for (const ch of line) {
      if (q) { if (ch === q) q = null; else cur += ch; }
      else if (ch === '"' || ch === "'") { q = ch; has = true; }
      else if (/\s/.test(ch)) { if (cur || has) args.push(cur); cur = ''; has = false; }
      else cur += ch;
    }
    if (cur || has) args.push(cur);
    return args;
  }

  async function run(line, { quiet = false } = {}) {
    line = String(line).trim();
    if (!line) return;
    if (!quiet) {
      if (!isOpen()) open(false);
      setPs1();
      print([ps1.cloneNode(true), ' ', h('span', { class: 'cmd' }, line)]);
    }
    const [name, ...args] = tokenize(line);
    const c = CMDS[name];
    if (!c) return print(`${name}: command not found. Try help`, 'err');
    if (c.auth && !S.token) return print(`${name}: login required (run: login)`, 'err');
    try {
      await c.run(args, io);
    } catch (e) {
      print(`${name}: ${e.message}`, 'err');
    }
    setPs1();
  }

  function complete() {
    const v = input.value;
    const parts = v.split(/\s+/);
    const last = parts[parts.length - 1];
    let cands;
    if (parts.length === 1) cands = Object.keys(CMDS).filter((n) => n.startsWith(last));
    else if (['rmimg'].includes(parts[0])) cands = (S.images || []).map((i) => i.file).filter((s) => s.startsWith(last));
    else if (parts[0] === 'caret' || parts[0] === 'font' || parts[0] === 'fonts') cands = [...(parts[0] === 'caret' ? CARETS : FONTS).map(([v]) => v), 'reset'].filter((v) => v.startsWith(last));
    else if (/^(bg|backgrounds?)$/.test(parts[0])) cands = [...BACKGROUND_IDS, 'reset'].filter((v) => v.startsWith(last));
    else if (parts[0] === 'set' && parts[1] === 'lang') cands = LANG_OPTS.map(([l]) => l).filter((l) => l !== 'detect' && l.startsWith(last));
    else {
      // page and folder names, read from the folder the terminal is in ("/x" from the top)
      const names = [...(S.pages || []).map((p) => p.slug), ...(S.folderNames || []).map((f) => f + '/')];
      const abs = last.startsWith('/');
      const base = abs || !S.cwd ? '' : S.cwd + '/';
      cands = names.filter((n) => n.startsWith(base + (abs ? last.slice(1) : last))).map((n) => (abs ? '/' : '') + n.slice(base.length));
    }
    if (!cands.length) return;
    if (cands.length === 1) {
      parts[parts.length - 1] = cands[0];
      input.value = parts.join(' ') + ' ';
      return;
    }
    let pre = cands[0];
    for (const c of cands) while (!c.startsWith(pre)) pre = pre.slice(0, -1);
    if (pre.length > last.length) {
      parts[parts.length - 1] = pre;
      input.value = parts.join(' ');
    } else print(cands.slice(0, 60).join('  '), 'dim');
  }

  async function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; } // stopPropagation: the page-wide esc handler would reopen it
    if (e.key === 'Tab') { e.preventDefault(); if (!pending) complete(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'l') { e.preventDefault(); out.replaceChildren(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      if (input.selectionStart !== input.selectionEnd) return;
      e.preventDefault();
      print([ps1.cloneNode(true), ' ', input.value + '^C']);
      input.value = '';
      if (pending) { pending = null; input.type = 'text'; setPs1(); }
      return;
    }
    if (e.key === 'ArrowUp' && !pending) { e.preventDefault(); if (hi > 0) { hi--; input.value = hist[hi] || ''; } return; }
    if (e.key === 'ArrowDown' && !pending) { e.preventDefault(); if (hi < hist.length) { hi++; input.value = hist[hi] || ''; } return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const line = input.value;
    input.value = '';
    if (pending) {
      const p = pending;
      pending = null;
      input.type = 'text';
      print([h('span', { class: 'dim' }, p.label + ' '), p.secret ? '•'.repeat(Math.min(line.length, 24)) : line]);
      await p.done(line);
      setPs1();
      return;
    }
    if (line.trim()) {
      if (hist[hist.length - 1] !== line) hist.push(line);
      hist = hist.slice(-200);
      hi = hist.length;
      LS.set('hist', JSON.stringify(hist));
    }
    if (!line.trim()) return print([ps1.cloneNode(true)]);
    await run(line);
  }

  // Ask a question in the terminal; the next line typed is the answer. Secret answers (tokens)
  // are hidden while typed and echoed as dots.
  function ask(label, done, { secret = true } = {}) {
    open();
    pending = { label, done, secret };
    input.type = secret ? 'password' : 'text';
    setPs1();
    input.focus();
  }

  return { open, close, toggle, isOpen, print, run, ask, setPs1, get input() { return input; } };
})();

shortcut('Terminal', 'tab', 'Complete a command or page name');
shortcut('Terminal', 'up / down', 'Earlier / later commands');
shortcut('Terminal', 'ctrl+l', 'Clear the screen');
shortcut('Terminal', 'esc', 'Close the terminal');
