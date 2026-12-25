// Small, safe edits to a note's blocks, used by the MCP server (src/mcp.js) through the page's
// room. Everything works on the block list the room already holds, so the result is sent to
// open tabs as ordinary per-block changes (bset / bdel), like a second person typing.
//
//   edit = { op, ... }
//   append            { markdown }                     add to the end of the page
//   prepend           { markdown }                     add to the start
//   append_to_section { heading, markdown }            add to the end of a section
//   replace_section   { heading, markdown }            replace what is under a heading (the heading stays)
//   replace_text      { find, replace, all? }          change text inside lines
//   tick              { text, done?, all? }            check / uncheck a to-do line (done defaults to true)
//   remove            { text, all? }                   delete lines that contain the text
//   relink            { from, to }                     point [[from]] and (/from) links at a renamed page
//
// Scripts and other code are plain text, not blocks: replaceInCode() swaps pieces of that text and returns
// the character changes (ops) open tabs apply. Several edits go in one call, all or nothing.

import { parseNote, cleanBlock, TEXTY } from '../public/assets/doc.js';
import { normSlug } from './util.js';

const MAX_BLOCKS = 20000;
const fail = (message) => Object.assign(new Error(message), { status: 400 });
const plain = (b) => String(b.x ?? '').replace(/\\(.)/g, '$1').trim();
const norm = (s) => String(s ?? '').replace(/\\(.)/g, '$1').trim().toLowerCase();
const level = (b) => (b.t === 'h1' ? 1 : b.t === 'h2' ? 2 : b.t === 'h3' ? 3 : 0);
const isEmpty = (b) => b.t === 'p' && !String(b.x ?? '').trim();

function blocksOf(markdown) {
  const md = String(markdown ?? '');
  if (!md.trim()) throw fail('markdown is empty');
  const out = parseNote(md).map(cleanBlock).filter(Boolean);
  while (out.length && isEmpty(out[out.length - 1])) out.pop();
  while (out.length && isEmpty(out[0])) out.shift();
  return out;
}

// the section under a heading: [start, end) indexes of its body (heading excluded)
function section(blocks, heading) {
  const want = norm(heading).replace(/^#+\s*/, '');
  const heads = blocks.map((b, i) => [b, i]).filter(([b]) => level(b));
  const hits = heads.filter(([b]) => norm(b.x) === want);
  if (!hits.length) {
    const names = heads.map(([b]) => plain(b)).slice(0, 30).join(', ') || 'none';
    throw fail(`no heading "${heading}" on this page (headings: ${names})`);
  }
  if (hits.length > 1) throw fail(`"${heading}" appears ${hits.length} times; use a more specific heading`);
  const [h, i] = hits[0];
  let end = blocks.length;
  for (let k = i + 1; k < blocks.length; k++) if (level(blocks[k]) && level(blocks[k]) <= level(h)) { end = k; break; }
  return [i + 1, end];
}

// place new blocks before trailing empty lines of the range, so sections keep their spacing
function insertAtEnd(blocks, start, end, add) {
  let at = end;
  while (at > start && isEmpty(blocks[at - 1])) at--;
  blocks.splice(at, 0, ...add);
}

// A to-do or bullet that is already on the page isn't added twice; a ticked to-do is reopened.
function dedupe(blocks, add, notes) {
  const keep = [];
  for (const b of add) {
    if ((b.t === 'todo' || b.t === 'li') && b.x) {
      const dup = blocks.find((o) => (o.t === 'todo' || o.t === 'li') && norm(o.x) === norm(b.x));
      if (dup) {
        if (dup.t === 'todo' && dup.c && b.t === 'todo' && !b.c) { dup.c = false; notes.push(`reopened "${plain(b)}"`); }
        else notes.push(`"${plain(b)}" is already there`);
        continue;
      }
    }
    keep.push(b);
  }
  return keep;
}

function matches(blocks, text, filter = () => true) {
  const q = norm(text);
  if (!q) throw fail('need some text to match');
  return blocks.filter((b) => TEXTY.has(b.t) && filter(b) && norm(b.x).includes(q));
}

function one(found, text, all) {
  if (!found.length) throw fail(`nothing on this page matches "${text}"`);
  if (found.length > 1 && !all) {
    throw fail(`${found.length} lines match "${text}": ${found.slice(0, 6).map((b) => `"${plain(b).slice(0, 60)}"`).join(', ')}. Use more of the text, or set all: true`);
  }
  return found;
}

// [[old]], [[old|label]] and [label](/old) -> the new page name
export function relinkText(x, from, to) {
  return String(x)
    .replace(/\[\[([^\]|]+)(\|[^\]]*)?\]\]/g, (m, name, label = '') => (normSlug(name.trim()) === from ? '[[' + to + label + ']]' : m))
    .replace(/\]\(\/([^)\s#?]*)([^)]*)\)/g, (m, path, rest) => {
      let p = path;
      try { p = decodeURIComponent(path); } catch {}
      return normSlug(p) === from ? '](/' + to + rest + ')' : m;
    });
}

// Returns the new block list plus a short human summary. Never changes `blocks` itself.
export function applyEdit(blocks, edit) {
  const next = blocks.map((b) => ({ ...b }));
  const notes = [];
  const op = edit?.op;

  if (op === 'append' || op === 'prepend') {
    const add = dedupe(next, blocksOf(edit.markdown), notes);
    if (add.length) {
      if (op === 'append') insertAtEnd(next, 0, next.length, add);
      else next.unshift(...add);
      notes.unshift(`${op === 'append' ? 'added' : 'added at the top:'} ${add.length} line${add.length === 1 ? '' : 's'}`);
    }
  } else if (op === 'append_to_section') {
    const [s, e] = section(next, edit.heading);
    const add = dedupe(next, blocksOf(edit.markdown), notes);
    if (add.length) {
      insertAtEnd(next, s, e, add);
      notes.unshift(`added ${add.length} line${add.length === 1 ? '' : 's'} under "${edit.heading}"`);
    }
  } else if (op === 'replace_section') {
    const [s, e] = section(next, edit.heading);
    const add = blocksOf(edit.markdown);
    next.splice(s, e - s, ...add);
    notes.push(`replaced the section "${edit.heading}" (${e - s} lines → ${add.length})`);
  } else if (op === 'replace_text') {
    const find = String(edit.find ?? '');
    if (!find) throw fail('need "find"');
    const hits = next.filter((b) => TEXTY.has(b.t) && String(b.x ?? '').includes(find));
    one(hits, find, edit.all);
    for (const b of hits) b.x = b.x.split(find).join(String(edit.replace ?? ''));
    notes.push(`changed ${hits.length} line${hits.length === 1 ? '' : 's'}`);
  } else if (op === 'tick') {
    const done = edit.done !== false;
    const hits = one(matches(next, edit.text, (b) => b.t === 'todo'), edit.text, edit.all);
    for (const b of hits) b.c = done;
    notes.push(`${done ? 'ticked' : 'unticked'} ${hits.map((b) => `"${plain(b)}"`).join(', ')}`);
  } else if (op === 'remove') {
    const hits = one(matches(next, edit.text), edit.text, edit.all);
    const gone = new Set(hits);
    notes.push(`removed ${hits.map((b) => `"${plain(b).slice(0, 60)}"`).join(', ')}`);
    for (let i = next.length - 1; i >= 0; i--) if (gone.has(next[i])) next.splice(i, 1);
  } else if (op === 'relink') {
    let n = 0;
    for (const b of next) {
      if (!TEXTY.has(b.t) || !b.x) continue;
      const x = relinkText(b.x, edit.from, edit.to);
      if (x !== b.x) { b.x = x; n++; }
    }
    if (n) notes.push(`updated links in ${n} line${n === 1 ? '' : 's'}`);
  } else {
    throw fail(`unknown edit "${op}"`);
  }

  if (next.length > MAX_BLOCKS) throw fail('page would have too many lines');
  return { blocks: next, summary: notes.join('; ') || 'no change' };
}

// Several edits, one after the other. The first that fails stops all of them: the caller keeps the old page.
function eachEdit(edits, run) {
  const notes = [];
  edits.forEach((e, i) => {
    try {
      notes.push(run(e));
    } catch (err) {
      if (edits.length > 1) err.message = `edit ${i + 1} of ${edits.length} failed, so none of them were made: ${err.message}`;
      throw err;
    }
  });
  return notes.join('; ');
}

export function applyEdits(blocks, edits) {
  let cur = blocks;
  const summary = eachEdit(edits, (e) => {
    const r = applyEdit(cur, e);
    cur = r.blocks;
    return r.summary;
  });
  return { blocks: cur, summary };
}

const MAX_OPS = 100; // more separate changes than this reach open tabs as one
const lineAt = (text, at) => text.slice(0, at).split('\n').length;
const lines = (s) => s.split('\n').length;

// Why a text was not found: show the real lines where it starts, so the script need not be read again.
function nearMiss(text, find) {
  const first = find.split('\n').map((l) => l.trim()).find(Boolean);
  if (!first) return '';
  const all = text.split('\n');
  const at = all.map((l) => l.trim()).indexOf(first);
  if (at < 0) return '. Read the lines you want to change with read_note';
  return `. It must match exactly, spaces included. From line ${at + 1} the page has:\n${all.slice(at, at + Math.min(lines(find) + 1, 20)).join('\n').slice(0, 2000)}`;
}

// Returns the new text, a summary, and the ops ({ p, d } delete, { p, i } insert) that lead to it.
// Each edit: { find, replace, all? }.
export function replaceInCode(before, edits) {
  let text = before;
  const ops = [];
  const nl = before.includes('\r\n') ? '\r\n' : '\n';
  const own = (s) => String(s ?? '').replace(/\r\n/g, '\n').replace(/\n/g, nl);
  const put = (p, d, i) => {
    if (d) ops.push({ p, d });
    if (i) ops.push({ p, i });
    text = text.slice(0, p) + i + text.slice(p + d);
  };
  const summary = eachEdit(edits, (e) => {
    const find = own(e.find);
    if (!find) throw fail('need "find"');
    if (typeof e.replace !== 'string') throw fail('need "replace" (an empty text deletes what was found)');
    const to = own(e.replace);
    const hits = [];
    for (let i = text.indexOf(find); i >= 0; i = text.indexOf(find, i + find.length)) hits.push(i);
    if (!hits.length) throw fail(`that text is not on this page${nearMiss(text, find)}`);
    if (hits.length > 1 && !e.all) throw fail(`that text is there ${hits.length} times (lines ${hits.slice(0, 12).map((i) => lineAt(text, i)).join(', ')}${hits.length > 12 ? ', ...' : ''}). Include a neighbouring line in "find", or set all: true`);
    if (find === to) return 'no change';
    const line = lineAt(text, hits[0]);
    if (hits.length > MAX_OPS) put(0, text.length, text.split(find).join(to));
    else for (const i of hits.reverse()) put(i, find.length, to);
    return hits.length === 1 ? `changed line ${line}` : `changed ${hits.length} places`;
  });
  if (ops.length > MAX_OPS) ops.splice(0, ops.length, { p: 0, d: before.length }, { p: 0, i: text });
  return { text, summary, ops: text === before ? [] : ops.filter((o) => o.d || o.i) };
}

// What changed between two block lists, as the live messages open tabs understand.
export function diffBlocks(before, after) {
  const old = new Map(before.map((b) => [b.id, b]));
  const keep = new Set(after.map((b) => b.id));
  const msgs = [];
  for (const b of before) if (!keep.has(b.id)) msgs.push({ t: 'bdel', id: b.id });
  let prev = null;
  for (const b of after) {
    const o = old.get(b.id);
    if (!o || JSON.stringify(o) !== JSON.stringify(b)) msgs.push({ t: 'bset', b, after: prev });
    prev = b.id;
  }
  return msgs;
}

