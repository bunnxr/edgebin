// Richer code colours: highlight.js leaves a lot of code plain (bash and PowerShell commands, flags, variables, members and
// pipes; calls and operators in most languages). This colours those leftovers. It only wraps text that has no colour yet, never changes the
// text itself, and runs as a highlight.js plugin, so the editor, the viewer and code blocks in notes all get it.
const CODE = new Set(['javascript', 'typescript', 'python', 'go', 'rust', 'c', 'cpp', 'csharp', 'java', 'kotlin', 'swift', 'php', 'ruby', 'lua']);
const modeOf = (l) => (l === 'bash' || l === 'shell' ? 'sh' : l === 'powershell' ? 'ps' : CODE.has(l) ? 'code' : l === 'xml' || l === 'svg' ? 'xml' : null);
// highlight.js groups that only wrap other code: the plain text inside them counts as plain too
const OPEN = /^(hljs-(function|class|params|subst)|language-\S+)$/;
const MAX = 1_600_000; // characters (whole files are coloured in a background worker)

const T = (cls, s) => `<span class="${cls}">${s}</span>`;
const OP = 'hljs-operator';
const VAR = 'hljs-variable';

// `s` is HTML-escaped, so < > & arrive as &lt; &gt; &amp;
const SH = /(\\\n)|(\n)|([ \t]+)|(\$?\(\(|\[\[?(?=\s)|\]\]?)|(\$?\(|[{}]|\)|;+)|((?:\d?(?:&gt;|&lt;)+(?:&amp;\d?)?|&amp;(?:&amp;|&gt;)?|\|{1,2}|=~|[!=]=|!(?=\s)))|((?:\+?=))|(--?[A-Za-z][\w-]*)|((?:https?:\/\/|(?:~|\.{1,2})?\/)[\w.\/@+:?=%~-]*)|(\d+(?:\.\d+)?(?![\w.\/:-]))|([A-Za-z_][\w.:@%+-]*)|(&(?:#x27|quot);|[\s\S])/g;
const CODE_RE = /(&(?:#x27|quot);)|((?:=&gt;|-&gt;|(?:&amp;|&lt;|&gt;|[=+\-*\/%!|^~?])+|:=))|([()[\]{}])|(\.[A-Za-z_]\w*(?=\s?\())|(\.[A-Za-z_]\w*)|([A-Za-z_$][\w$]*)|(\d\w*)/g;

function shell(st, s) {
  return s.replace(SH, (m, cont, nl, sp, test, group, op, eq, flag, path, num, word, other, at) => {
    const fresh = st.fresh; // at the start of a word
    st.fresh = !!(cont || nl || sp || test || group || op);
    if (cont) return m;
    if (nl) { st.cmd = !st.list; st.bol = true; st.decl = st.val = false; return m; }
    if (sp) { if (st.val) { st.val = false; st.cmd = true; } return m; }
    const bol = st.bol;
    st.bol = false;
    if (test) { st.cmd = false; if (test.endsWith('((')) st.math = 2; return T('hljs-punctuation', m); }
    if (group) {
      if (group === '(' && st.eq) { st.list = true; st.val = false; }
      const close = group === ')';
      if (st.math) { st.math += close ? -1 : group === '(' ? 1 : 0; st.cmd = false; return T('hljs-punctuation', m); }
      if (close) st.list = false;
      st.eq = st.decl = false;
      st.cmd = !close && !st.list;
      return T('hljs-punctuation', m);
    }
    const value = st.eq; // right after an =
    st.eq = false;
    if (op) { st.cmd = !st.math && /^(\|{1,2}|&amp;(&amp;)?|!)$/.test(op); if (st.cmd) st.decl = false; return T(OP, m); }
    if (eq) { st.eq = true; return T(OP, m); }
    if (flag && fresh) { st.cmd = false; return T('hljs-attr', m); }
    if (path && (fresh || value)) { const c = st.cmd; st.cmd = false; return T(c ? 'hlx-cmd' : 'hlx-path', m); }
    if (num && (fresh || value)) { st.cmd = false; return T('hljs-number', m); }
    if (word) {
      const next = s.slice(at + m.length, at + m.length + 2);
      if (fresh && /^\w+$/.test(m) && /^\+?=/.test(next) && next !== '==') { st.val = st.cmd; st.cmd = false; return T(VAR, m); }
      if (!fresh) return m;
      if (st.decl || st.math) return T(VAR, m);
      if (!st.cmd) return m;
      st.cmd = false;
      if (bol && /^[)|]/.test(next) && next !== '||') return T('hljs-literal', m); // a `case` choice: start)
      return T('hlx-cmd', m);
    }
    st.cmd = false;
    return m;
  });
}

// PowerShell. Colours cmdlets it does not know, members, [types], hashtable keys and pipes.
const PS = /(`\n)|(\n)|([ \t]+)|(\[[A-Za-z][\w.]*(?:\[\])?\])|([()[\]{}])|(;)|(&(?:#x27|quot);)|((?:&amp;|&gt;|&lt;|[|=+*\/%!-]|\.\.|::)+)|(\.[A-Za-z_]\w*)|((?:https?:\/\/|[A-Za-z]:\\|\.{1,2}[\\/]|~[\\/])[^\s'"();|{},<&]*)|(\d[\w.]*)|([A-Za-z_][\w.:\\-]*)/g;
function power(st, s) {
  return s.replace(PS, (m, cont, nl, sp, cast, br, semi, quote, op, member, path, num, word, at) => {
    if (cont || sp || quote) return m;
    if (nl || semi) { st.cmd = true; st.stat = false; return m; }
    const cmd = st.cmd;
    const stat = st.stat; // after ::
    st.cmd = st.stat = false;
    if (cast) return T('hljs-punctuation', '[') + T('hljs-type', m.slice(1, -1)) + T('hljs-punctuation', ']');
    if (br) {
      const open = '([{'.includes(br);
      if (!open) st.depth = Math.max(0, st.depth - 1);
      const out = T('hlx-b' + (st.depth % 3), m);
      if (open) { st.depth++; st.cmd = br !== '['; }
      return out;
    }
    if (op) { st.stat = m === '::'; st.cmd = /(\||&amp;|^=)$/.test(m); return T(OP, m); }
    const next = s.slice(at + m.length, at + m.length + 40);
    if (member) return '.' + T(next[0] === '(' ? 'hljs-title function_' : 'hljs-property', m.slice(1));
    if (path) return T(cmd ? 'hlx-cmd' : 'hlx-path', m);
    if (num) return T('hljs-number', m);
    if (at === 0 && /^[KMGTP]B$/i.test(m)) return T('hljs-number', m); // 10MB
    if (stat) return T(next[0] === '(' ? 'hljs-title function_' : 'hljs-property', m);
    if (/^\s*=(?!=)/.test(next)) return T('hljs-attr', m); // a hashtable key or attribute setting
    return cmd ? T('hlx-cmd', m) : m;
  });
}

// Inside strings: printf placeholders and escapes, and the bash variables highlight.js misses ($*, $?, $A$B; not in '...', where $ is only text)
const inString = (mode, s, expands) => s.replace(mode === 'ps' ? /`[^\s<&]|\{\d+(?::[^{}<&]*)?\}/g : /%[-+0 #]*(?:\d+|\*)?(?:\.\d+)?(?:s|[difxXqbcu%](?!\w))|\\(?:033|e|x1b)\[[\d;]*m|\\[nrtabe\\$]|\$(?:[*@#?!\d]|[A-Za-z_]\w*)/g,
  (m) => m[0] === '$' && !expands ? m : T(m[0] === '$' ? VAR : 'hljs-char escape_', m));

const start = () => ({ cmd: true, bol: true, fresh: true, val: false, eq: false, list: false, decl: false, math: 0, stat: false, depth: 0 });

function code(st, s) {
  return s.replace(CODE_RE, (m, quote, op, br, method, prop, word, num, at) => {
    if (op) return T(OP, m);
    if (br) {
      const open = '([{'.includes(br);
      if (!open) st.depth = Math.max(0, st.depth - 1);
      const out = T('hlx-b' + (st.depth % 3), m);
      if (open) st.depth++;
      return out;
    }
    if (method) return '.' + T('hljs-title function_', m.slice(1));
    if (prop) return '.' + T('hljs-property', m.slice(1));
    if (word) {
      if (/^\s?\(/.test(s.slice(at + m.length, at + m.length + 2))) return T('hljs-title function_', m);
      if (/^[A-Z][A-Z0-9_]{2,}$/.test(m)) return T('hljs-literal', m);
      if (/^[A-Z]\w*[a-z]\w*$/.test(m)) return T('hljs-type', m);
    }
    return m;
  });
}

// XML: the <![CDATA[ and ]]> around raw text, and the text itself
let raw = false;
function xml(s) {
  let out = '';
  for (const part of s.split(/(&lt;!\[CDATA\[|\]\]&gt;)/)) {
    if (!part) continue;
    if (part.startsWith('&lt;![CDATA[')) { raw = true; out += T('hljs-meta', part); }
    else if (raw && part === ']]&gt;') { raw = false; out += T('hljs-meta', part); }
    else out += raw && part.trim() ? T('hljs-string', part) : part;
  }
  return out;
}

export function enrich(html, lang) {
  raw = false;
  const top = modeOf(lang);
  if (html.length > MAX * 3 || (!top && !html.includes('"language-'))) return html;
  let st = start();
  const stack = []; // what to go back to when a group closes
  let plain = true;
  let str = false; // directly inside a string
  let expands = true; // and one where $x is a variable
  let mode = top;
  let out = '';
  const re = /<span class="([^"]*)">|<\/span>|[^<]+/g;
  let m;
  while ((m = re.exec(html))) {
    const s = m[0];
    if (m[1] !== undefined) {
      stack.push([plain, mode, str, st]);
      const wrap = OPEN.test(m[1]);
      if (plain && !wrap && mode === 'sh') {
        // what a coloured word means for the words after it
        const end = html.indexOf('<', re.lastIndex);
        const w = html.slice(re.lastIndex, end);
        const kw = m[1] === 'hljs-keyword' && /^(if|then|elif|else|do|while|until)$/.test(w);
        if (kw) st.cmd = true;
        else if (m[1] !== 'hljs-comment') st.cmd = false;
        if (m[1] === 'hljs-built_in') st.decl = /^(local|export|readonly|declare|typeset|read|unset)$/.test(w);
        st.fresh = st.bol = st.eq = false;
      }
      if (plain && mode === 'ps' && !wrap) { st.cmd = m[1] === 'hljs-keyword' && html.startsWith('return', re.lastIndex); st.stat = false; }
      if (m[1].startsWith('language-')) mode = modeOf(m[1].slice(9));
      const sub = m[1] === 'hljs-subst'; // the code inside a string's $( ) or ${ }
      if (sub || m[1].startsWith('language-')) st = start();
      plain = wrap && (plain || (sub && mode) || m[1].startsWith('language-'));
      str = m[1] === 'hljs-string' && (mode === 'sh' || mode === 'ps');
      if (str) expands = !html.startsWith('&#x27;', re.lastIndex);
      // PowerShell: parameters look like bash flags, and the @ of @{ } and @( ) like an operator
      if (mode === 'ps' && m[1] === 'hljs-literal' && html[re.lastIndex] === '-') out += '<span class="hljs-attr">';
      else if (mode === 'ps' && m[1] === VAR && /^\$(true|false|null)</i.test(html.slice(re.lastIndex, re.lastIndex + 7))) out += '<span class="hljs-literal">';
      else if (mode === 'ps' && m[1] === 'hljs-selector-tag') out += '<span class="hljs-operator">';
      else out += s;
    } else if (s === '</span>') {
      [plain, mode, str, st] = stack.pop() || [true, top, false, st];
      out += s;
    } else if (str) out += inString(mode, s, expands);
    else out += !plain ? s : mode === 'sh' ? shell(st, s) : mode === 'ps' ? power(st, s) : mode === 'code' ? code(st, s) : mode === 'xml' ? xml(s) : s;
  }
  return out;
}

export function addRichColours(hljs) {
  hljs.addPlugin({ 'after:highlight': (r) => { try { r.value = enrich(r.value, r.language); } catch {} } });
}

// highlight.js output cut into lines, each one valid HTML by itself
export function splitHtmlLines(html) {
  const out = [];
  const stack = [];
  let cur = '';
  const re = /(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[1]) { stack.push(m[1]); cur += m[1]; }
    else if (m[2]) { stack.pop(); cur += m[2]; }
    else if (m[3]) { out.push(cur + '</span>'.repeat(stack.length)); cur = stack.join(''); }
    else cur += m[4];
  }
  out.push(cur);
  return out;
}
