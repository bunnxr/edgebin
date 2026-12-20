// The `export` command.
//   export                 the page you are on, as a file with its own extension (a note: .md, a Python page: .py …)
//   export <page>          another page, the same way
//   export -md             as markdown (a code page is wrapped in a code block)
//   export -txt / -html    plain text / a web page
//   export -pdf            a PDF (text on A4 pages; if the page has characters the PDF fonts lack, the browser's own
//                          "Save as PDF" print window opens instead, which can draw everything)
//   export -json           the page with its details, as JSON
//   export -py, -sh …      any other extension: the text saved under that extension
//   export -a              every page in a .zip of .md files      (export -a -json: one JSON backup instead)
import { S, api, enc, fmtSize, h } from './core.js';
import * as DOC from '../doc.js';
import { currentText } from './live.js';
import { renderCode, renderMd } from './render.js';
import { resolve } from './cmd-pages.js';
import { makePdf, winAnsi } from './pdf.js';
import { zip } from './zip.js';

const day = () => new Date().toISOString().slice(0, 10);
const isNote = (lang) => DOC.isNoteLang(lang) || lang === 'markdown';
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function save(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

// the page's text and type: what is on screen for this page, else fetched
async function source(r) {
  if (r.slug === S.slug && r.rev == null && (S.doc || S.page)) return { text: currentText(), lang: S.doc?.lang || S.page?.meta?.l || 'md' };
  const d = await api('pages/' + enc(r.slug) + (r.rev != null ? '@' + r.rev : ''));
  return { text: d.content || '', lang: d.meta?.l || 'md' };
}

// markdown inline marks -> plain text
const plain = (x) => DOC.unescInline(String(x || '').replace(/!\[([^\]]*)\]\([^)]*\)/g, '[image: $1]').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)').replace(/\*\*|~~|==|\+\+|`/g, ''));

// the page as items for the PDF writer
function pdfItems(name, text, lang) {
  const items = [{ text: name, font: 'B', size: 20, before: 0 }];
  if (!isNote(lang)) {
    for (const l of text.split('\n')) items.push({ text: l, font: 'M', size: 9.5, nowrap: false });
    return items;
  }
  let n = 0;
  for (const b of DOC.parseNote(lang === 'todo' ? DOC.serializeNote(DOC.toTodoBlocks(DOC.parseNote(text))) : text)) {
    const ind = (b.n || 0) * 18;
    n = b.t === 'ol' ? n + 1 : 0;
    switch (b.t) {
      case 'h1': items.push({ text: plain(b.x), font: 'B', size: 18, before: 14 }); break;
      case 'h2': items.push({ text: plain(b.x), font: 'B', size: 15, before: 12 }); break;
      case 'h3': items.push({ text: plain(b.x), font: 'B', size: 12.5, before: 10 }); break;
      case 'todo': items.push({ text: (b.c ? '[x] ' : '[ ] ') + plain(b.x), font: 'R', size: 11, indent: ind, before: 4 }); break;
      case 'li': items.push({ text: '\u2022 ' + plain(b.x), font: 'R', size: 11, indent: ind, before: 3 }); break;
      case 'ol': items.push({ text: `${n}. ` + plain(b.x), font: 'R', size: 11, indent: ind, before: 3 }); break;
      case 'quote': items.push({ text: '> ' + plain(b.x), font: 'I', size: 11, indent: 12, before: 4 }); break;
      case 'code': case 'raw': String(b.x || '').split('\n').forEach((l, i) => items.push({ text: l, font: 'M', size: 9.5, indent: 8, before: i ? 0 : 6 })); break;
      case 'img': items.push({ text: `[image: ${b.a || b.s || ''}]`, font: 'I', size: 10, before: 6 }); break;
      case 'hr': items.push({ text: '\u2014'.repeat(24), font: 'R', size: 11, before: 6 }); break;
      default: items.push({ text: plain(b.x), font: 'R', size: 11, before: 6 });
    }
  }
  return items;
}

// the browser's print window with the page laid out for paper ("Save as PDF" there): handles any script
function printPage(name, text, lang) {
  const body = isNote(lang) ? renderMd(text) : renderCode(text, lang);
  const frame = h('iframe', { style: 'position:fixed;right:0;bottom:0;width:0;height:0;border:0', 'aria-hidden': 'true' });
  document.body.append(frame);
  const d = frame.contentDocument;
  d.open();
  d.write(`<!doctype html><meta charset="utf-8"><title>${escHtml(name)}</title><style>body{font:12pt/1.5 system-ui,sans-serif;margin:0;color:#111}h1,h2,h3{line-height:1.25}pre,code{font-family:Consolas,monospace;font-size:10pt}pre{white-space:pre-wrap;border:1px solid #ccc;padding:8px}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:3px 8px}img{max-width:100%}@page{margin:18mm}</style><h1>${escHtml(name)}</h1>${body.outerHTML}`);
  d.close();
  setTimeout(() => { frame.contentWindow.focus(); frame.contentWindow.print(); setTimeout(() => frame.remove(), 120000); }, 400);
}

async function exportAll(json, io) {
  const r = await fetch('/api/export', { headers: { authorization: 'Bearer ' + S.token } });
  if (!r.ok) throw new Error(r.status + ' ' + r.statusText);
  if (json) {
    const blob = await r.blob();
    save(blob, `${S.site}-backup-${day()}.json`);
    return io.ok(`backup saved (${fmtSize(blob.size)})`);
  }
  const { pages } = await r.json();
  const used = new Set();
  const files = pages.map((p) => {
    let n = `${p.slug}.md`; // every page as .md
    for (let i = 2; used.has(n); i++) n = `${p.slug}-${i}.md`;
    used.add(n);
    return { name: n, data: p.content || '' };
  });
  const blob = zip(files);
  save(blob, `${S.site}-all-${day()}.zip`);
  io.ok(`${files.length} page(s) as .md files in one .zip (${fmtSize(blob.size)})`);
}

export async function runExport(args, io) {
  const flags = args.filter((a) => a.startsWith('-')).map((a) => a.slice(1).toLowerCase());
  const rest = args.filter((a) => !a.startsWith('-'));
  if (flags.includes('a')) return exportAll(flags.includes('json') || flags.includes('j'), io);
  const bad = flags.find((f) => !/^[a-z0-9]{1,8}$/.test(f));
  if (bad !== undefined || flags.length > 1) return io.err('usage: export [page] [-md | -txt | -html | -pdf | -json | -<extension>]   or   export -a (all pages, zipped)');
  const r = resolve(rest[0]);
  const { text, lang } = await source(r);
  const base = r.slug.split('/').pop() || r.slug;
  const ext = flags[0];
  const own = DOC.EXT[lang] || (/^[a-z0-9]{1,8}$/.test(lang) ? lang : 'txt');
  let data;
  let name;
  let type = 'text/plain;charset=utf-8';
  if (!ext) {
    name = `${base}.${isNote(lang) ? 'md' : own}`; // a note is markdown; a file keeps its own extension
    data = text;
  } else if (ext === 'md') {
    name = `${base}.md`;
    data = isNote(lang) ? text : `# ${r.slug}\n\n\`\`\`${lang === 'text' ? '' : lang}\n${text.replace(/\n$/, '')}\n\`\`\`\n`;
  } else if (ext === 'html') {
    name = `${base}.html`;
    type = 'text/html;charset=utf-8';
    const body = isNote(lang) ? renderMd(text).outerHTML : renderCode(text, lang).outerHTML;
    data = `<!doctype html><meta charset="utf-8"><title>${escHtml(r.slug)}</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:800px;margin:2rem auto;padding:0 1rem}pre{background:#f4f4f4;padding:10px;overflow:auto}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:3px 8px}</style><h1>${escHtml(r.slug)}</h1>${body}`;
  } else if (ext === 'json') {
    name = `${base}.json`;
    type = 'application/json';
    data = JSON.stringify({ site: S.site, page: r.slug, lang, exported: new Date().toISOString(), content: text }, null, 2);
  } else if (ext === 'pdf') {
    const items = pdfItems(r.slug, text, lang);
    const latin = items.map((it) => winAnsi(it.text));
    if (latin.some((t) => t === null)) {
      printPage(r.slug, text, lang);
      return io.out('this page has characters the PDF fonts cannot draw, so the print window opened: choose "Save as PDF" there', 'warn');
    }
    items.forEach((it, i) => { it.text = latin[i]; });
    const bytes = makePdf(items, r.slug);
    save(new Blob([bytes], { type: 'application/pdf' }), `${base}.pdf`);
    return io.ok(`${base}.pdf saved (${fmtSize(bytes.length)})`);
  } else {
    name = `${base}.${ext}`; // any other extension: the text under that name
    data = text;
  }
  const blob = new Blob([data], { type });
  save(blob, name);
  io.ok(`${name} saved (${fmtSize(blob.size)})`);
}
