// Languages: highlight.js loading, the language list, and language detection (signatures first, then highlight.js).
import { $, S, h, svg } from './core.js';
import { go } from './nav.js';
import { splitHtmlLines } from './hl-extra.js';

let hljsP = null;
export function loadHljs() {
  if (window.hljs) return Promise.resolve(window.hljs);
  if (!S.hljsUrl) return Promise.resolve(null);
  return (hljsP ||= new Promise((res) => {
    const s = h('script', { src: S.hljsUrl });
    s.onload = () => res(window.hljs || null);
    s.onerror = () => { hljsP = null; res(null); };
    document.head.append(s);
  }));
}

// A whole file as coloured HTML, one string per line (null = no colours for it). Done in a background worker, so the page
// stays free however long the file is. The last few answers are kept: a page is drawn twice when it opens.
const MAX_COLOUR = 1_600_000;
const done = []; // { text, lang, lines }, newest first
const jobs = new Map();
let worker = null;
let jobId = 0;
function startWorker() {
  try {
    worker = new Worker(S.hljsUrl);
    worker.onmessage = ({ data }) => { const j = jobs.get(data.id); jobs.delete(data.id); j?.(data.lines); };
    worker.onerror = () => { worker = false; for (const j of jobs.values()) j(null); jobs.clear(); };
  } catch { worker = false; }
}
export const colouredAlready = (text, lang) => done.find((d) => d.lang === lang && d.text === text)?.lines || null;
export async function colourLines(text, lang) {
  const L = hlName(lang);
  if (!L || !S.hljsUrl || text.length > MAX_COLOUR) return null;
  const had = colouredAlready(text, lang);
  if (had) return had;
  if (worker === null) startWorker();
  let lines = null;
  if (worker) lines = await new Promise((res) => { jobs.set(++jobId, res); worker.postMessage({ id: jobId, text, lang: L }); });
  else if (text.length < 300_000) { // no workers here: on the page itself
    const hl = await loadHljs();
    try { if (hl?.getLanguage(L)) lines = splitHtmlLines(hl.highlight(text, { language: L, ignoreIllegals: true }).value); } catch {}
  }
  if (lines) { done.unshift({ text, lang, lines }); done.length = Math.min(done.length, 3); }
  return lines;
}
export const HL_ALIAS = { md: 'markdown', sh: 'bash', zsh: 'bash', py: 'python', js: 'javascript', ts: 'typescript', rs: 'rust', rb: 'ruby', yml: 'yaml', ps1: 'powershell', kt: 'kotlin', toml: 'ini', conf: 'nginx', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', svg: 'xml', note: 'markdown' };
export const FROM_HL = { python: 'py', javascript: 'js', typescript: 'ts', bash: 'sh', shell: 'sh', csharp: 'cs', plaintext: 'text', 'php-template': 'php', 'python-repl': 'py' };
export const hlName = (l) => (['text', 'txt', 'plain', 'csv', ''].includes(l || '') ? null : HL_ALIAS[l] || l);

export const LANG_OPTS = [
  ['md', 'note'], ['todo', 'to-do list'], ['detect', '⟲ detect language'], ['text', 'plain text'], ['markdown', 'markdown'],
  ['sh', 'shell'], ['js', 'javascript'], ['ts', 'typescript'], ['py', 'python'], ['go', 'go'], ['rust', 'rust'],
  ['json', 'json'], ['yaml', 'yaml'], ['toml', 'toml'], ['ini', 'ini'], ['html', 'html'], ['css', 'css'], ['scss', 'scss'],
  ['sql', 'sql'], ['c', 'c'], ['cpp', 'c++'], ['cs', 'c#'], ['java', 'java'], ['kotlin', 'kotlin'], ['swift', 'swift'],
  ['php', 'php'], ['ruby', 'ruby'], ['lua', 'lua'], ['perl', 'perl'], ['r', 'r'], ['graphql', 'graphql'], ['xml', 'xml'],
  ['svg', 'svg'], ['dockerfile', 'dockerfile'], ['nginx', 'nginx'], ['makefile', 'makefile'], ['diff', 'diff'],
  ['powershell', 'powershell'], ['csv', 'csv'],
];
export const langLabel = (l) => (LANG_OPTS.find(([v]) => v === l)?.[1] || l || 'note').replace(/^⟲ /, '');

// Guess the language of some text: cheap signatures first, then highlight.js's auto-detection.
export async function detectLang(text, minRelevance = 6) {
  const t = String(text || '').trim();
  if (!t) return null;
  const first = t.split('\n', 1)[0];
  if (/^#!.*\b(bash|sh|zsh)\b/.test(first)) return 'sh';
  if (/^#!.*python/.test(first)) return 'py';
  if (/^#!.*node/.test(first)) return 'js';
  if (/^<\?php/.test(t)) return 'php';
  if (/^<!doctype html|^<html[\s>]/i.test(t)) return 'html';
  if (/^<svg[\s>]/i.test(t)) return 'svg';
  if (/^<\?xml/.test(t)) return /<svg[\s>]/.test(t) ? 'svg' : 'xml';
  if (/^[[{]/.test(t)) { try { JSON.parse(t); return 'json'; } catch {} }
  if (/^FROM\s+\S+/im.test(t) && /^(RUN|CMD|COPY|ENTRYPOINT|WORKDIR)\s/m.test(t)) return 'dockerfile';
  if (/^(diff --git |--- \S|@@ -\d)/m.test(t) && /^[+-]/m.test(t)) return 'diff';
  const sig = signatureLang(t);
  if (sig) return sig;
  // highlight.js happily "finds" C# or Ruby in ordinary writing; prose and markdown stop here
  const prose = proseKind(t);
  if (prose) return prose;
  const hl = await loadHljs();
  if (!hl) return null;
  const subset = [...new Set(LANG_OPTS.map(([v]) => hlName(v)).filter(Boolean))].filter((l) => hl.getLanguage(l));
  const r = hl.highlightAuto(clip(t), subset);
  // highlight.js alone is easily fooled on short snippets: insist on a clear winner
  if (!r.language || r.relevance < minRelevance || (r.secondBest && r.relevance - r.secondBest.relevance < 3)) return 'text';
  return FROM_HL[r.language] || r.language;
}

// Weighted tell-tale patterns for common languages; the best score wins if it's convincing.
export const SIGS = {
  py: [[/^\s*def \w+\(.*\):\s*$/m, 4], [/^\s*(from \w[\w.]* )?import \w/m, 2], [/^\s*class \w+(\(.*\))?:\s*$/m, 3], [/\bself\./, 2], [/^if __name__ == ['"]__main__['"]:/m, 5], [/\bprint\(/, 1], [/^\s*(elif|except|with) .*:\s*$/m, 3], [/\bf"[^"]*\{/, 2], [/:\s*$\n\s{2,}\S/m, 1]],
  js: [[/\b(const|let) \w+\s*=/, 2], [/=>\s*[{(\w]/, 2], [/\bfunction\s*\w*\s*\(/, 2], [/\bconsole\.\w+\(/, 3], [/\brequire\(['"]/, 3], [/\b(module\.exports|export (default|const|function))\b/, 3], [/\bdocument\.|window\./, 2], [/;\s*$/m, 1]],
  ts: [[/:\s*(string|number|boolean|void|any|unknown)\b/, 3], [/\binterface \w+\s*\{/, 4], [/\btype \w+\s*=/, 3], [/<\w+>\(/, 1], [/\b(public|private|readonly) \w+:/, 2]],
  go: [[/^package \w+/m, 5], [/\bfunc (\(\w+ \*?\w+\) )?\w+\(/, 4], [/:=/, 2], [/\bfmt\.\w+\(/, 3], [/^import \(/m, 3]],
  rust: [[/\bfn \w+\(/, 3], [/\blet mut\b/, 4], [/\b(impl|pub fn|use std::)\b/, 3], [/\w+!\(/, 2], [/->\s*\w+/, 1], [/::\w+/, 1]],
  c: [[/^#include\s*[<"]/m, 4], [/\bint main\s*\(/, 3], [/\bprintf\s*\(/, 2], [/\b(malloc|sizeof)\b/, 2]],
  cpp: [[/^#include\s*<(iostream|vector|string|map)>/m, 5], [/\bstd::/, 4], [/\bcout\s*<</, 3], [/\btemplate\s*</, 3]],
  java: [[/\bpublic (static )?(class|void|interface)\b/, 4], [/\bSystem\.out\.print/, 5], [/\b(private|protected) \w+ \w+;/, 2], [/^import java\./m, 5]],
  cs: [[/^using System/m, 5], [/\bnamespace \w+/, 3], [/\bConsole\.Write/, 5], [/\bpublic (async )?(Task|void|string|int)\b/, 2]],
  php: [[/\$\w+\s*=/, 2], [/\bfunction \w+\(\$/, 3], [/\becho\b/, 1], [/->\w+\(/, 1]],
  ruby: [[/^\s*def \w+[^:]*$/m, 2], [/^\s*end\s*$/m, 3], [/\bputs\b/, 3], [/\bdo \|\w+\|/, 4], [/^require ['"]/m, 3], [/@\w+\s*=/, 1]],
  sh: [[/^\s*(sudo |apt(-get)? |brew |npm |npx |pip |git |cd |ls |echo |export |curl |docker |kubectl |systemctl |chmod |mkdir )/m, 3], [/^\s*(fi|done|esac)\s*$/m, 4], [/\$\{?\w+\}?/, 1], [/^\s*if \[\[? /m, 4], [/\s&&\s|\s\|\s/, 1], [/^\$ /m, 3]],
  powershell: [[/\b(Get|Set|New|Remove|Write)-\w+/, 5], [/\$\w+\s*=\s*/, 1], [/-\w+ \$\w+/, 1]],
  sql: [[/\bSELECT\b[\s\S]+\bFROM\b/, 5], [/^\s*select\s+[\w*.,\s]+\s+from\s+\w+/im, 4], [/\b(INSERT INTO|UPDATE \w+ SET|CREATE TABLE|DELETE FROM)\b/i, 5], [/\bWHERE\b/, 1], [/\b(JOIN|GROUP BY|ORDER BY)\b/, 2]],
  css: [[/^\s*[.#]?[\w-]+[^{}\n;]{0,80}\{\s*$/m, 2], [/^\s*[\w-]+\s*:\s*[^;{}]+;\s*$/m, 2], [/@media|@import|!important/, 3]],
  yaml: [[/^[\w-]+:\s*$/m, 2], [/^\s+[\w-]+:\s+\S/m, 1], [/^\s*-\s+[\w-]+:\s/m, 3], [/^---\s*$/m, 1]],
  html: [[/<\/?(div|span|p|a|body|head|script|style|ul|li|table)\b[^>]*>/i, 4]],
  lua: [[/\blocal \w+\s*=/, 3], [/\bfunction \w+[.:]\w+\(/, 3], [/^\s*end\s*$/m, 1], [/\bthen\b/, 2]],
  kotlin: [[/\bfun \w+\(/, 4], [/\bval \w+\s*[:=]/, 3], [/\bprintln\(/, 1]],
  swift: [[/\bfunc \w+\(/, 2], [/\bvar \w+\s*:\s*\w+/, 2], [/\bguard let\b|\bif let\b/, 4], [/^import (Foundation|SwiftUI|UIKit)/m, 5]],
  nginx: [[/\b(server|location)\s+[^{]*\{/, 3], [/\b(listen|server_name|proxy_pass|root)\s+[^;]+;/, 4]],
  ini: [[/^\[[\w .-]+\]\s*$/m, 3], [/^\w[\w.-]*\s*=\s*.+$/m, 1]],
};
// Is this writing rather than code? Returns 'markdown' (formatted notes), 'text' (plain prose) or
// null (could be code). Code is dense with symbols and short tokens and rarely has sentences;
// writing has long runs of words, sentence punctuation and (for markdown) **bold**, lists, links.
export function proseKind(t) {
  const sample = clip(t);
  const lines = sample.split('\n').filter((l) => l.trim());
  if (!lines.length) return null;
  const words = sample.match(/[A-Za-zÀ-ɏ']{2,}/g) || [];
  const letters = (sample.match(/[A-Za-zÀ-ɏ]/g) || []).length;
  const symbols = (sample.match(/[{}[\]();=<>$\\|&^%]/g) || []).length;
  const density = symbols / Math.max(1, letters);
  // sentences: a capitalised start or a run of 6+ words ending in . ! ? or :
  const sentences = (sample.match(/[A-Za-z][^.!?\n]{25,}[.!?](\s|$)/g) || []).length;
  const wordyLines = lines.filter((l) => (l.match(/[A-Za-z']{2,}/g) || []).length >= 8).length;
  const codeLines = lines.filter((l) => /[;{}]\s*$|^\s*(}|\)|\]|#include|import |from \S+ import|def |class |function |const |let |var |public |private |return\b|if\s*\(|for\s*\()/.test(l)).length;
  const md = [
    /\*\*[^*\n]+\*\*/, /(^|\s)_[^_\n]+_(\s|$)/, /^\s{0,3}#{1,6}\s+\S/m, /^\s*[-*+]\s+\S.{10,}/m, /^\s*\d+[.)]\s+\S.{10,}/m,
    /\[[^\]]+\]\([^)\s]+\)/, /^\s*>\s+\S/m, /^\s*[-*]\s+\[[ xX]\]\s/m, /`[^`\n]+`/,
  ].filter((re) => re.test(sample)).length;
  if (codeLines >= Math.max(3, lines.length * 0.3) && density > 0.06) return null;
  const prosey = wordyLines >= Math.max(1, lines.length * 0.3) || sentences >= 2;
  if (!prosey || density > 0.12 || words.length < 12) return null;
  return md >= 2 ? 'markdown' : 'text';
}

// Detection only looks at a bounded sample (8,000 chars, lines cut to 300) so even a huge paste
// can never freeze the page.
const clip = (t) => t.slice(0, 8000).split('\n').map((l) => l.slice(0, 300)).join('\n');

export function signatureLang(t) {
  const sample = clip(t);
  if (sample.split('\n').length < 2 && sample.length < 40) return null;
  let best = null;
  let bestScore = 0;
  let second = 0;
  for (const [lang, pats] of Object.entries(SIGS)) {
    let s = 0;
    for (const [re, w] of pats) if (re.test(sample)) s += w;
    if (s > bestScore) { second = bestScore; bestScore = s; best = lang; }
    else if (s > second) second = s;
  }
  // a few languages are supersets of others
  if (best === 'js' && (SIGS.ts.some(([re]) => re.test(sample)))) best = 'ts';
  if (best === 'c' && /\bstd::|#include\s*<(iostream|vector|string)>/.test(sample)) best = 'cpp';
  return bestScore >= 5 && bestScore - second >= 2 ? best : null;
}
