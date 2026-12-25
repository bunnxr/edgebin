// The parts of a script with their line numbers, worked out from its text each time (MCP tool script_outline), so
// Claude can read and change one part without loading the rest. A rough reading, not a real parser: functions and
// classes, "# --- Title ---" style headings, and whatever code lies between them.

const NAME = '[\\w:.-]+';
const PARTS = {
  powershell: [new RegExp(`^\\s*(?:function|filter|class)\\s+(${NAME})`, 'i')],
  sh: [new RegExp(`^\\s*function\\s+(${NAME})`), new RegExp(`^\\s*(${NAME})\\s*\\(\\s*\\)\\s*(?:[{(]|$)`)],
  py: [/^\s*(?:async\s+)?(?:def|class)\s+(\w+)/],
  js: [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s*\*?|class)\s+([\w$]+)/, /^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/],
  other: [/^\s*(?:(?:pub|public|private|protected|static|export|async|local)\s+)*(?:function|func|fn|def|class|sub)\s+([\w$.:]+)/i],
};
PARTS.ts = PARTS.js;

const HEAD = [
  /^#region\s+(.+)$/i, // PowerShell
  /^(?:#|\/\/|--|;|::|REM)\s*[-=#*~]{3,}\s*([^\s\-=#*~].*?)\s*[-=#*~]*$/i, // # --- Title ---
  /^#{2,}\s+(.+?)\s*#*$/, // ## Title
];
const RULE = /^(?:#|\/\/|--|;)\s*[-=#*~]{4,}$/; // a line of dashes above and below a title
const TITLE = /^(?:#|\/\/|--|;)+\s*(\S.*)$/;

const indentOf = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;

// Lines inside a multi-line text or comment: what looks like code there is not code.
function quoted(lines, lang) {
  const skip = new Set();
  let end = null; // matches the line that closes it
  lines.forEach((l, i) => {
    if (end) {
      skip.add(i);
      if (end(l)) end = null;
      return;
    }
    if (lang === 'sh') {
      const m = !/^\s*#/.test(l) && l.match(/(?<!<)<<(-?)\s*(["']?)([A-Za-z_]\w*)\2/);
      if (m) end = (x) => (m[1] ? x.replace(/^\t+/, '') : x) === m[3];
    } else if (lang === 'powershell') {
      const m = l.match(/@(["'])\s*$/);
      if (m) end = (x) => x.startsWith(m[1] + '@');
      else if (l.includes('<#') && !l.includes('#>', l.indexOf('<#'))) end = (x) => x.includes('#>');
    } else if (lang === 'py') {
      const m = l.match(/"""|'''/);
      if (m && l.split(m[0]).length % 2 === 0) end = (x) => x.includes(m[0]);
    }
  });
  return skip;
}

// [{ name, from, to, depth }], lines counted from 1. Empty when the script has no parts to speak of.
export function outline(text, lang) {
  const lines = String(text).replace(/\r/g, '').replace(/\n$/, '').split('\n');
  const skip = quoted(lines, lang);
  const last = (i) => { while (i > 0 && !lines[i].trim()) i--; return i; };
  const parts = [];

  lines.forEach((l, i) => {
    if (skip.has(i)) return;
    let name = null;
    for (const re of PARTS[lang] || PARTS.other) if ((name = l.match(re)?.[1])) break;
    if (!name) return;
    const ind = indentOf(l);
    let to = i;
    if (lang === 'py') {
      let k = i;
      let open = 0; // arguments may run over several lines
      for (; k < lines.length; k++) {
        open += lines[k].split(/[([{]/).length - lines[k].split(/[)\]}]/).length;
        if (open <= 0) break;
      }
      if (k === lines.length) k = i;
      for (k++; k < lines.length && (skip.has(k) || !lines[k].trim() || indentOf(lines[k]) > ind); k++);
      to = Math.max(i, last(k - 1));
    } else if (/=>.*[^{(\[,\s]\s*;\s*(\/\/.*)?$/.test(l)) { // const f = (x) => x + 1;
      to = i;
    } else if (!/[{(].*[})]\s*;?\s*(#.*|\/\/.*)?$/.test(l) || !/\{.*\}/.test(l)) { // not all on one line
      let k = i + 1;
      while (k < lines.length && (skip.has(k) || !/^\s*(\}|\)|end\b)/i.test(lines[k]) || indentOf(lines[k]) > ind || /^\s*\)[^{]*\{\s*$/.test(lines[k]))) k++;
      to = k < lines.length ? k : i;
      if (to === i) { // no closing line to be found: up to the next part
        k = i + 1;
        while (k < lines.length && !(PARTS[lang] || PARTS.other).some((re) => re.test(lines[k]))) k++;
        to = last(k - 1);
      }
    }
    parts.push({ name, from: i, to });
  });

  const heads = [];
  const inside = (i) => parts.some((p) => i > p.from && i <= p.to);
  lines.forEach((l, i) => {
    if (skip.has(i) || inside(i) || (i === 0 && l.startsWith('#!'))) return;
    let name = null;
    let from = i;
    if (RULE.test(lines[i - 1] || '') && RULE.test(lines[i + 1] || '')) { name = l.match(TITLE)?.[1]; from = i - 1; }
    if (!name && !RULE.test(l)) for (const re of HEAD) if ((name = l.match(re)?.[1])) break;
    if (name) heads.push({ name: name.trim().slice(0, 80), from, head: true });
  });
  heads.forEach((h, i) => { h.to = last((heads[i + 1]?.from ?? lines.length) - 1); });

  const all = [...heads, ...parts].sort((a, b) => a.from - b.from || b.to - a.to);
  if (!all.length) return [];
  const open = [];
  const out = [];
  let next = 0; // the first line no part has covered yet
  const gap = (to) => {
    let from = next;
    while (from < to && !lines[from].trim()) from++;
    if (from < to) out.push({ name: '(other code)', from: from + 1, to: last(to - 1) + 1, depth: 0 });
  };
  for (const p of all) {
    while (open.length && open[open.length - 1].to < p.from) open.pop();
    if (!open.length) gap(p.from);
    out.push({ name: p.name, from: p.from + 1, to: p.to + 1, depth: open.length });
    open.push(p);
    next = Math.max(next, p.to + 1);
  }
  gap(lines.length);
  return out;
}
