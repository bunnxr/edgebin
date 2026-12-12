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

