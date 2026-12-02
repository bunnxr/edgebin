// Tiny, safe markdown renderer (no raw HTML — everything is escaped first).
// Supports: headings, paragraphs, fenced code, lists (nested, ordered, tasks), blockquotes,
// tables, hr, images, links, autolinks, [[wiki links]], **bold**, *italic*, ++underline++,
// ~~strike~~, ==mark==, `code`, and backslash escapes (\* is a literal star).
(function () {
  'use strict';

  const esc = (s) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function safeUrl(u) {
    u = u.trim();
    if (/^(https?:|mailto:)/i.test(u)) return u;
    if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return '#'; // javascript:, data:, vbscript: ...
    return u;
  }

  const slugify = (s) =>
    s.toLowerCase().replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/g, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-');

  const pageHref = (name) => '/' + name.trim().toLowerCase().replace(/\s+/g, '-');

  function inline(src) {
    const slots = [];
    const keep = (html) => '\u0000' + (slots.push(html) - 1) + '\u0000';
    let s = src;

    // backslash escapes: the character is kept literally
    s = s.replace(/\\([!-/:-@[-`{-~])/g, (_, ch) => keep(esc(ch)));
    // code spans next so nothing inside them is formatted
    s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, __, code) => keep('<code>' + esc(code.trim()) + '</code>'));
    s = esc(s);
    // images ![alt](src "title")
    s = s.replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+&quot;([^)]*?)&quot;)?\s*\)/g, (_, alt, url, title) =>
      keep(`<img src="${safeUrl(url)}" alt="${alt}"${title ? ` title="${title}"` : ''} loading="lazy" decoding="async">`),
    );
    // [[wiki link]] or [[page|label]]
    s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, page, label) =>
      keep(`<a class="wiki" data-wiki="${page}" href="${pageHref(page)}">${label || page}</a>`),
    );
    // links [text](url "title")
    s = s.replace(/\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+&quot;([^)]*?)&quot;)?\s*\)/g, (_, label, url, title) => {
      const href = safeUrl(url);
      const ext = /^https?:/i.test(href);
      return keep(
        `<a href="${href}"${title ? ` title="${title}"` : ''}${ext ? ' target="_blank" rel="noopener noreferrer"' : ''}>`,
      ) + label + keep('</a>');
    });
    // bare URLs
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, (_, pre, url) =>
      pre + keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`),
    );
    s = s
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/(^|[^_\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>')
      .replace(/\+\+(?=\S)([\s\S]*?\S)\+\+/g, '<u>$1</u>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
      .replace(/==(?=\S)([\s\S]*?\S)==/g, '<mark>$1</mark>')
      .replace(/\^(?=\S)([^^\n]*?\S)\^/g, '<sup>$1</sup>') // ^superscript^ (footnote marks)
      .replace(/( {2,}|\\)\n/g, '<br>')
      .replace(/\n/g, '<br>');
    // restore (twice, slots can nest one level)
    for (let i = 0; i < 2; i++) s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => slots[n]);
    return s;
  }

  const RE = {
    fence: /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/,
    heading: /^(#{1,6})\s+(.*?)\s*#*\s*$/,
    hr: /^\s{0,3}([-*_])(\s*\1){2,}\s*$/,
    quote: /^\s{0,3}>\s?/,
    list: /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/,
    tableSep: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/,
  };

  const splitRow = (line) =>
    line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

  function isBlockStart(line, next) {
    return (
      RE.fence.test(line) || RE.heading.test(line) || RE.hr.test(line) || RE.quote.test(line) || RE.list.test(line) ||
      (line.includes('|') && next !== undefined && RE.tableSep.test(next))
    );
  }

  function blocks(lines) {
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }

      let m;
      if ((m = line.match(RE.fence))) {
        const fence = m[2];
        const lang = m[3];
        const body = [];
        const close = new RegExp('^\\s*' + (fence[0] === '`' ? '`' : '~') + '{' + fence.length + ',}\\s*$');
        i++;
        while (i < lines.length && !close.test(lines[i])) {
          body.push(lines[i]);
          i++;
        }
        i++;
        out.push(`<pre class="codeblock"><code${lang ? ` class="language-${esc(lang)}" data-lang="${esc(lang)}"` : ''}>${esc(body.join('\n'))}</code></pre>`);
        continue;
      }
      if ((m = line.match(RE.heading))) {
        const lvl = m[1].length;
        const html = inline(m[2]);
        out.push(`<h${lvl} id="${slugify(html)}">${html}</h${lvl}>`);
        i++;
        continue;
      }
      if (RE.hr.test(line)) { out.push('<hr>'); i++; continue; }
      if (RE.quote.test(line)) {
        const body = [];
        while (i < lines.length && lines[i].trim() && RE.quote.test(lines[i])) body.push(lines[i++].replace(RE.quote, ''));
        out.push('<blockquote>' + blocks(body) + '</blockquote>');
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1])) {
        const head = splitRow(line);
        const aligns = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : /^:-/.test(c) ? 'left' : ''));
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(splitRow(lines[i++]));
        const cell = (tag, txt, k) => `<${tag}${aligns[k] ? ` style="text-align:${aligns[k]}"` : ''}>${inline(txt || '')}</${tag}>`;
        out.push(
          '<div class="tablewrap"><table><thead><tr>' + head.map((h, k) => cell('th', h, k)).join('') + '</tr></thead><tbody>' +
          rows.map((r) => '<tr>' + head.map((_, k) => cell('td', r[k], k)).join('') + '</tr>').join('') +
          '</tbody></table></div>',
        );
        continue;
      }
      if ((m = line.match(RE.list))) {
        const base = m[1].length;
        const ordered = /\d/.test(m[2]);
        const start = ordered ? parseInt(m[2], 10) : 1;
        const items = [];
        while (i < lines.length) {
          const l = lines[i];
          const lm = l.match(RE.list);
          if (lm && lm[1].length === base && /\d/.test(lm[2]) === ordered) {
            items.push([lm[3]]);
            i++;
          } else if (l.trim() && items.length && ((l.match(/^\s*/)[0].length > base) || (!lm && !isBlockStart(l, lines[i + 1])))) {
            items[items.length - 1].push(l.replace(new RegExp('^\\s{0,' + (base + 4) + '}'), ''));
            i++;
          } else if (!l.trim() && i + 1 < lines.length && items.length && (lines[i + 1].match(/^\s*/)[0].length > base) ) {
            items[items.length - 1].push('');
            i++;
          } else break;
        }
        const lis = items.map((it) => {
          let first = it[0];
          let cls = '';
          const task = first.match(/^\[([ xX])\]\s+(.*)$/);
          if (task) {
            cls = task[1] !== ' ' ? ' class="task done"' : ' class="task"';
            first = `<input type="checkbox" disabled${task[1] !== ' ' ? ' checked' : ''}> ` + inline(task[2]);
          } else first = inline(first);
          const rest = it.slice(1);
          const sub = rest.length ? blocks(rest) : '';
          return `<li${cls}>${first}${sub}</li>`;
        });
        out.push(ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${lis.join('')}</ol>` : `<ul>${lis.join('')}</ul>`);
        continue;
      }
      // paragraph
      const para = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i], lines[i + 1])) para.push(lines[i++]);
      out.push('<p>' + inline(para.join('\n')) + '</p>');
    }
    return out.join('\n');
  }

  function render(src) {
    return blocks(String(src || '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'));
  }

  window.MD = { render, esc, inline };
})();
