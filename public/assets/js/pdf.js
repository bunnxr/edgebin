// A small PDF writer for "export -pdf": text laid out on A4 pages with the standard PDF fonts (no library, no
// network). Latin text only: that is what those fonts hold. winAnsi() returns null for anything else, and the
// export falls back to the browser's own print-to-PDF, which can draw every script.

const SPECIAL = { '\u2013': 0x96, '\u2014': 0x97, '\u2018': 0x91, '\u2019': 0x92, '\u201c': 0x93, '\u201d': 0x94, '\u2022': 0x95, '\u2026': 0x85, '\u20ac': 0x80, '\u2122': 0x99, '\u00a0': 0x20, '\u2192': 0x2d, '\u2713': 0x78 };

// text -> a string of single bytes in WinAnsi, or null if it holds a character the PDF fonts do not have
export function winAnsi(s) {
  let out = '';
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    if (ch === '\t') out += '  ';
    else if (c < 0x20) continue;
    else if (SPECIAL[ch]) out += String.fromCharCode(SPECIAL[ch]);
    else if (c <= 0x7e || (c >= 0xa0 && c <= 0xff)) out += ch;
    else return null;
  }
  return out;
}
const esc = (s) => s.replace(/[\\()]/g, '\\$&');

const W = 595.28, H = 841.89, MARGIN = 56;
let ctx = null;
// Helvetica and Arial have the same widths, so the canvas can measure for us; Courier is 0.6 em a character
function width(text, font, size) {
  if (font === 'M') return text.length * size * 0.6;
  ctx ||= document.createElement('canvas').getContext('2d');
  ctx.font = `${font === 'B' ? 'bold ' : font === 'I' ? 'italic ' : ''}${size}px Arial, Helvetica, sans-serif`;
  return ctx.measureText(text).width;
}
function wrap(text, font, size, maxW) {
  const out = [];
  let line = '';
  for (const word of text.split(/(\s+)/)) {
    if (!word) continue;
    if (width(line + word, font, size) <= maxW || !line.trim()) {
      line += word;
      while (width(line, font, size) > maxW && line.length > 1) { // one very long word: cut it
        let k = line.length - 1;
        while (k > 1 && width(line.slice(0, k), font, size) > maxW) k--;
        out.push(line.slice(0, k));
        line = line.slice(k);
      }
    } else { out.push(line.trimEnd()); line = word.trimStart(); }
  }
  if (line.trim() || !out.length) out.push(line.trimEnd());
  return out;
}

// items: [{ text, font: 'R' | 'B' | 'I' | 'M', size, indent?, before? }]  ->  Uint8Array (the .pdf file)
export function makePdf(items, title = '') {
  const pages = [];
  let page = [];
  let y = H - MARGIN;
  const push = (text, font, size, x, gap) => {
    const lh = size * 1.38;
    if (y - gap - lh < MARGIN) { pages.push(page); page = []; y = H - MARGIN; gap = 0; }
    y -= gap + lh;
    if (text) page.push(`BT /F${'RBMI'.indexOf(font) + 1} ${size} Tf ${x.toFixed(1)} ${(y + size * 0.25).toFixed(1)} Td (${esc(text)}) Tj ET`);
  };
  for (const it of items) {
    const x = MARGIN + (it.indent || 0);
    const maxW = W - MARGIN - x;
    const lines = it.text === '' ? [''] : it.nowrap ? [it.text] : wrap(it.text, it.font, it.size, maxW);
    lines.forEach((l, i) => push(l, it.font, it.size, x, i === 0 ? (it.before || 0) : 0));
  }
  pages.push(page);
  // objects: 1 catalog, 2 page tree, 3-6 fonts, then a page and its content for each page
  const objs = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const kids = pages.map((_, i) => `${7 + i * 2} 0 R`).join(' ');
  objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  ['Helvetica', 'Helvetica-Bold', 'Courier', 'Helvetica-Oblique'].forEach((f, i) => { objs[3 + i] = `<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`; });
  pages.forEach((p, i) => {
    const stream = p.join('\n');
    objs[7 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> /Contents ${8 + i * 2} 0 R >>`;
    objs[8 + i * 2] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let pdf = '%PDF-1.4\n';
  const offs = [];
  for (let n = 1; n < objs.length; n++) { offs[n] = pdf.length; pdf += `${n} 0 obj\n${objs[n]}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length}\n0000000000 65535 f \n` + offs.slice(1).map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += `trailer\n<< /Size ${objs.length} /Root 1 0 R${title ? ` /Info << /Title (${esc(title)}) >>` : ''} >>\nstartxref\n${xref}\n%%EOF`;
  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 255;
  return bytes;
}
