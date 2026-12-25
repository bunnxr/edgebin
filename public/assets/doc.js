// Shared by the browser (app.js) and the Worker's live rooms (src/room.js):
//   * notes: a list of blocks <-> markdown (what KV stores and curl reads)
//   * code: single-character-range operational transform for live text editing
//
// A note block:  { id, t, x?, c?, n?, l?, s?, a? }
//   t  p | h1 | h2 | h3 | quote | li | ol | todo | code | img | hr | raw
//   x  inline markdown (text blocks), source (code / raw)
//   c  checked (todo) · i important (todo, written "!! " before the text) · n indent 0-6 (li / ol / todo) · l language (code) · s src / a alt (img)

// 'todo' is a note too (a list of blocks), but only checklist items are allowed in it
export const isNoteLang = (l) => !l || l === 'md' || l === 'note' || l === 'todo';

const TYPES = new Set(['p', 'h1', 'h2', 'h3', 'quote', 'li', 'ol', 'todo', 'code', 'img', 'hr', 'raw']);
const LISTY = new Set(['li', 'ol', 'todo']);
export const TEXTY = new Set(['p', 'h1', 'h2', 'h3', 'quote', 'li', 'ol', 'todo']);

const ID_ALPHA = 'abcdefghijkmnpqrstuvwxyz23456789';
export function newId(n = 8) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  let s = '';
  for (const x of b) s += ID_ALPHA[x % ID_ALPHA.length];
  return s;
}

export function cleanBlock(b) {
  if (!b || typeof b !== 'object') return null;
  const t = TYPES.has(b.t) ? b.t : 'p';
  const id = typeof b.id === 'string' && /^[\w-]{1,24}$/.test(b.id) ? b.id : newId();
  const o = { id, t };
  if (t === 'img') {
    o.s = String(b.s ?? '').slice(0, 2048);
    o.a = String(b.a ?? '').slice(0, 300);
  } else if (t !== 'hr') o.x = String(b.x ?? '').slice(0, 400000);
  if (t === 'todo') { o.c = !!b.c; if (b.i) o.i = true; }
  if (LISTY.has(t)) o.n = Math.max(0, Math.min(6, Number(b.n) | 0));
  if (t === 'code') o.l = String(b.l ?? '').replace(/[^\w+#.-]/g, '').slice(0, 24);
  return o;
}

// ------------------------------------------------------------------ inline escaping
// Text typed into a note is literal: escape whatever md.js would otherwise read as formatting.
export function escInline(s) {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/([*`[\]^])/g, '\\$1') // ] too, or text like "[9]" inside a link label breaks the link; ^ is superscript
    .replace(/~~/g, '\\~\\~')
    .replace(/\+\+/g, '\\+\\+')
    .replace(/==/g, '\\=\\=')
    .replace(/(^|[^\w\\])_/g, '$1\\_');
}
export const unescInline = (s) => String(s).replace(/\\([!-/:-@[-`{-~])/g, '$1');

// ------------------------------------------------------------------ markdown -> blocks
const RE = {
  fence: /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/,
  heading: /^(#{1,6})\s+(.*)$/,
  hr: /^\s{0,3}([-*_])(\s*\1){2,}\s*$/,
  img: /^!\[([^\]]*)\]\(\s*([^)\s]+)\s*\)\s*$/,
  todo: /^(\s*)[-*+]\s+\[([ xX])\](?:\s(.*))?$/,
  li: /^(\s*)[-*+]\s+(.*)$/,
  ol: /^(\s*)\d{1,9}[.)]\s+(.*)$/,
  quote: /^\s{0,3}>\s?(.*)$/,
  tableSep: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/,
};
const indentOf = (s) => Math.min(6, Math.floor(s.replace(/\t/g, '  ').length / 2));

function isStart(line, next) {
  return (
    RE.fence.test(line) || RE.heading.test(line) || RE.hr.test(line) || RE.img.test(line) ||
    RE.todo.test(line) || RE.li.test(line) || RE.ol.test(line) || RE.quote.test(line) ||
    (line.includes('|') && next !== undefined && RE.tableSep.test(next))
  );
}

// Blocks are separated by one blank line (none inside a list or a quote); every blank line more
// than that is an empty line you left there, and comes back as one.
const tightPair = (a, b) => (LISTY.has(a) && LISTY.has(b)) || (a === 'quote' && b === 'quote');

export function parseNote(md) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let blanks = 0;
  let prevT = null;
  const push = (b) => {
    if (prevT !== null) for (let k = blanks - (tightPair(prevT, b.t) ? 0 : 1); k > 0; k--) out.push({ id: newId(), t: 'p', x: '' });
    out.push({ id: newId(), ...b });
    prevT = b.t;
    blanks = 0;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { blanks++; i++; continue; }
    let m;
    if ((m = line.match(RE.fence))) {
      const fence = m[1];
      const close = new RegExp('^\\s*' + (fence[0] === '`' ? '`' : '~') + '{' + fence.length + ',}\\s*$');
      const body = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) body.push(lines[i++]);
      i++;
      push({ t: 'code', l: m[2] || '', x: body.join('\n') });
      continue;
    }
    if ((m = line.match(RE.heading))) {
      push({ t: 'h' + Math.min(3, m[1].length), x: m[2].replace(/\s+#+\s*$/, '') });
      i++;
      continue;
    }
    if (RE.hr.test(line)) { push({ t: 'hr' }); i++; continue; }
    if ((m = line.match(RE.img))) { push({ t: 'img', a: m[1], s: m[2] }); i++; continue; }
    if ((m = line.match(RE.todo))) { { const imp = /^!!(\s|$)/.test(m[3] || ''); push({ t: 'todo', n: indentOf(m[1]), c: m[2] !== ' ', ...(imp ? { i: true } : {}), x: imp ? (m[3] || '').replace(/^!!\s?/, '') : m[3] || '' }); } i++; continue; }
    if ((m = line.match(RE.li))) { push({ t: 'li', n: indentOf(m[1]), x: m[2] }); i++; continue; }
    if ((m = line.match(RE.ol))) { push({ t: 'ol', n: indentOf(m[1]), x: m[2] }); i++; continue; }
    if ((m = line.match(RE.quote))) { push({ t: 'quote', x: m[1] }); i++; continue; }
    if (line.includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1])) {
      const body = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) body.push(lines[i++]);
      push({ t: 'raw', x: body.join('\n') });
      continue;
    }
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !isStart(lines[i], lines[i + 1])) para.push(lines[i++]);
    push({ t: 'p', x: para.join('\n') });
  }
  return out;
}

// ------------------------------------------------------------------ blocks -> markdown
const P_START = /^(\s*)(#{1,6}\s|[-*+](\s|$)|\d{1,9}[.)]\s|>|`{3}|~{3}|!\[|([-*_])(\s*\4){2,}\s*$)/;
const oneLine = (x) => String(x ?? '').replace(/\n+/g, ' ');

function blockMd(b, num) {
  const pre = '  '.repeat(b.n || 0);
  switch (b.t) {
    case 'h1': return '# ' + oneLine(b.x);
    case 'h2': return '## ' + oneLine(b.x);
    case 'h3': return '### ' + oneLine(b.x);
    case 'quote': return '> ' + oneLine(b.x);
    case 'li': return pre + '- ' + oneLine(b.x);
    case 'ol': return pre + num + '. ' + oneLine(b.x);
    case 'todo': return pre + '- [' + (b.c ? 'x' : ' ') + '] ' + (b.i ? '!! ' : '') + oneLine(b.x);
    case 'code': {
      const x = String(b.x ?? '');
      const runs = x.match(/`{3,}/g) || [];
      const fence = '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
      return fence + (b.l || '') + '\n' + x + '\n' + fence;
    }
    case 'img': return `![${String(b.a ?? '').replace(/[[\]\n]/g, '')}](${String(b.s ?? '').replace(/[\s()]/g, encodeURIComponent)})`;
    case 'hr': return '---';
    case 'raw': return String(b.x ?? '');
    default:
      return String(b.x ?? '')
        .replace(/\n{2,}/g, '\n')
        .split('\n')
        .map((l) => (P_START.test(l) ? l.replace(/^(\s*)/, '$1\\') : l))
        .join('\n');
  }
}

export function serializeNote(blocks) {
  let out = '';
  let prev = null;
  let cnt = [];
  let gap = 0; // empty lines since the last block, written as extra blank lines
  for (const b of blocks || []) {
    let num = 1;
    if (b.t === 'ol') {
      cnt.length = (b.n || 0) + 1;
      num = cnt[b.n || 0] = (cnt[b.n || 0] || 0) + 1;
    } else if (LISTY.has(b.t)) {
      cnt.length = (b.n || 0) + 1;
      cnt[b.n || 0] = 0;
    } else cnt = [];
    const s = blockMd(b, num);
    if (b.t === 'p' && !s.trim()) { if (prev) gap++; continue; }
    if (prev) out += (tightPair(prev.t, b.t) ? '\n' : '\n\n') + '\n'.repeat(gap);
    gap = 0;
    out += s;
    prev = b;
  }
  return out ? out + '\n' : '';
}

// Switching a page between note and code keeps the text faithful in both directions.
export function noteToText(blocks, lang) {
  const real = (blocks || []).filter((b) => !(b.t === 'p' && !String(b.x ?? '').trim()));
  if (lang === 'markdown') return serializeNote(real);
  if (real.length === 1 && real[0].t === 'code') return real[0].x;
  if (real.every((b) => b.t === 'p' || b.t === 'code')) {
    return real.map((b) => (b.t === 'code' ? b.x : unescInline(b.x))).join('\n\n') + (real.length ? '\n' : '');
  }
  return serializeNote(real);
}

export function textToNote(text, fromLang) {
  const t = String(text ?? '');
  if (!t.trim()) return [];
  if (!fromLang || fromLang === 'markdown' || isNoteLang(fromLang)) return parseNote(t);
  if (fromLang === 'text' || fromLang === 'txt') {
    return t.replace(/\r\n?/g, '\n').split(/\n\s*\n/).filter((p) => p.trim()).map((p) => ({ id: newId(), t: 'p', x: escInline(p) }));
  }
  return [{ id: newId(), t: 'code', l: fromLang, x: t.replace(/\n$/, '') }];
}

// ------------------------------------------------------------------ OT for live code editing
// An op is an insert {p, i} or a delete {p, d}. xform(a, b) rewrites a so it applies after b.
// Ties between two inserts at one position go to `aWins`. An insert that lands strictly
// inside a concurrently deleted range is dropped (and the delete grows to cover it).
export const isIns = (o) => typeof o.i === 'string';

export function applyOp(s, o) {
  return isIns(o) ? s.slice(0, o.p) + o.i + s.slice(o.p) : s.slice(0, o.p) + s.slice(o.p + o.d);
}

export function xform(a, b, aWins) {
  if (isIns(a)) {
    if (isIns(b)) return a.p < b.p || (a.p === b.p && aWins) ? a : { p: a.p + b.i.length, i: a.i };
    if (a.p <= b.p) return a;
    if (a.p >= b.p + b.d) return { p: a.p - b.d, i: a.i };
    return { p: b.p, i: '' };
  }
  if (isIns(b)) {
    if (b.p <= a.p) return { p: a.p + b.i.length, d: a.d };
    if (b.p >= a.p + a.d) return a;
    return { p: a.p, d: a.d + b.i.length };
  }
  const a2 = a.p + a.d;
  const b2 = b.p + b.d;
  const overlap = Math.max(0, Math.min(a2, b2) - Math.max(a.p, b.p));
  const p = a.p <= b.p ? a.p : a.p >= b2 ? a.p - b.d : b.p;
  return { p, d: a.d - overlap };
}

// Where a caret / peer cursor ends up after an op.
export function xpos(pos, o) {
  if (isIns(o)) return o.p < pos ? pos + o.i.length : pos;
  if (pos <= o.p) return pos;
  return pos >= o.p + o.d ? pos - o.d : o.p;
}

// Merge b into a (b applied right after a) when they touch; else null.
export function compose(a, b) {
  if (isIns(a) && isIns(b) && b.p >= a.p && b.p <= a.p + a.i.length) {
    const k = b.p - a.p;
    return { p: a.p, i: a.i.slice(0, k) + b.i + a.i.slice(k) };
  }
  if (!isIns(a) && !isIns(b)) {
    if (b.p === a.p) return { p: a.p, d: a.d + b.d };
    if (b.p + b.d === a.p) return { p: b.p, d: a.d + b.d };
  }
  if (isIns(a) && !isIns(b) && b.p >= a.p && b.p + b.d <= a.p + a.i.length) {
    const k = b.p - a.p;
    return { p: a.p, i: a.i.slice(0, k) + a.i.slice(k + b.d) };
  }
  return null;
}

// Minimal delete + insert turning a into b (common prefix / suffix).
export function diffOps(a, b) {
  if (a === b) return [];
  let p = 0;
  const max = Math.min(a.length, b.length);
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  const ops = [];
  const d = a.length - p - s;
  if (d > 0) ops.push({ p, d });
  const ins = b.slice(p, b.length - s);
  if (ins) ops.push({ p, i: ins });
  return ops;
}

export function cleanOp(o) {
  if (!o || typeof o !== 'object' || !Number.isInteger(o.p) || o.p < 0) return null;
  if (typeof o.i === 'string') return o.i.length <= 4_000_000 ? { p: o.p, i: o.i } : null;
  if (Number.isInteger(o.d) && o.d >= 0) return { p: o.p, d: o.d };
  return null;
}

// A to-do list page holds nothing but tasks: every text block becomes a task (one per line), sub-tasks go one
// level deep, and images, dividers and empty lines are dropped. Ids are kept, so a change is a small diff.
export function toTodoBlocks(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.t === 'todo') { out.push({ ...b, n: Math.min(1, b.n || 0) }); continue; }
    if (b.t === 'img' || b.t === 'hr') continue;
    const lines = String(b.x ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
    const n = LISTY.has(b.t) ? Math.min(1, b.n || 0) : 0;
    lines.forEach((x, i) => out.push({ id: i === 0 && typeof b.id === 'string' ? b.id : newId(), t: 'todo', c: false, n, x: b.t === 'code' || b.t === 'raw' ? escInline(x) : x }));
  }
  return out;
}

// Is this text XML? 'xml', 'svg', or null: also null for web pages, their fragments, and JSX. Used when something is
// pasted (js/lang.js) and when Claude saves a page without saying what it is (src/mcp.js).
const HTML_TAG = /^(?:html|head|body|title|meta|link|base|script|style|template|slot|div|span|p|a|b|i|u|s|em|strong|small|mark|kbd|sub|sup|br|hr|h[1-6]|ul|ol|li|dl|dt|dd|table|thead|tbody|tfoot|tr|td|th|caption|form|input|button|label|select|option|textarea|fieldset|img|picture|video|audio|source|canvas|iframe|nav|main|header|footer|section|article|aside|figure|figcaption|details|summary|pre|code|blockquote|center|font|dialog)$/i;
export function xmlKind(text) {
  let t = String(text || '').replace(/^\ufeff/, '').trim();
  const declared = /^<\?xml[\s?]/.test(t);
  // what may come before the first tag: <?...?>, <!-- ... --> and <!DOCTYPE ...>
  for (let m; (m = t.match(/^<(\?|!--|!DOCTYPE\b)/i)); ) {
    const close = m[1] === '?' ? '?>' : m[1] === '!--' ? '-->' : /^[^>]*\[/.test(t) ? ']>' : '>';
    const at = t.indexOf(close);
    if (at < 0) return declared ? 'xml' : null;
    t = t.slice(at + close.length).trimStart();
  }
  const root = t.match(/^<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)(?=[\s/>])/)?.[1];
  if (root && /^(?:svg:)?svg$/.test(root)) return 'svg';
  if (declared) return 'xml';
  if (!root || HTML_TAG.test(root)) return null;
  if (!/(?:\/|<\/[\w.:-]+\s*|--)>$/.test(t)) return null; // ends with a closed tag
  if (!t.includes('</' + root) && !/^<[^<>]*\/>/.test(t)) return null; // and the first one is closed
  if (/=\{|>\s*\{[A-Za-z_]\w*[.(}]/.test(t.slice(0, 8000))) return null; // JSX
  return 'xml';
}

// The type a new page starts with when nobody chose one: "todo" in its own name (not its folder's) makes it a to-do list.
// A name with an ending (todo.py) is a file, not a list.
export function newPageLang(slug) {
  const name = String(slug || '').split('/').pop();
  return /to-?do(?!n)/i.test(name) && !/\.\w+$/.test(name) ? 'todo' : 'md';
}
// would a to-do list hold these blocks without changing or dropping any?
export const onlyTasks = (blocks) => blocks.every((b) => (b.t === 'todo' && (b.n || 0) <= 1) || (b.t === 'p' && !String(b.x || '').trim()));

// Each person's own folder: their new pages go there, and it starts unfolded in their palette. Add a person here.
export const HOMES = { bunnxr: 'bunny', sanji: 'sanji' };
export const inHomes = (slug) => Object.values(HOMES).some((f) => slug.startsWith(f + '/'));

// The file extension each page type is saved under (downloads, export).
export const EXT = {
  md: 'md', todo: 'md', markdown: 'md', text: 'txt', txt: 'txt', js: 'js', javascript: 'js', ts: 'ts', typescript: 'ts',
  json: 'json', html: 'html', css: 'css', sh: 'sh', bash: 'sh', zsh: 'sh', py: 'py', python: 'py', go: 'go',
  rust: 'rs', rs: 'rs', yaml: 'yaml', yml: 'yaml', toml: 'toml', sql: 'sql', dockerfile: 'Dockerfile',
  nginx: 'conf', ini: 'ini', xml: 'xml', c: 'c', cpp: 'cpp', java: 'java', php: 'php', ruby: 'rb', rb: 'rb',
  diff: 'diff', powershell: 'ps1', ps1: 'ps1', lua: 'lua', kotlin: 'kt', swift: 'swift', csv: 'csv',
  cs: 'cs', csharp: 'cs', scss: 'scss', makefile: 'mk', r: 'r', perl: 'pl', graphql: 'graphql', svg: 'svg', note: 'md',
};
