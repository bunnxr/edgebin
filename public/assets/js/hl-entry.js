// The syntax highlighter, packed on its own as dist/hl.js (build.mjs) and only loaded when there is code to colour.
// In the page it is window.hljs (code blocks in notes, language detection). As a Web Worker it colours whole scripts for
// the editor and the version view (colourLines in lang.js), so a long file never holds up typing or scrolling.
import hljs from 'highlight.js/lib/common';
import powershell from 'highlight.js/lib/languages/powershell';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import nginx from 'highlight.js/lib/languages/nginx';
import { addRichColours, splitHtmlLines } from './hl-extra.js';

hljs.registerLanguage('powershell', powershell);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('nginx', nginx);
addRichColours(hljs);
self.hljs = hljs;

if (typeof document === 'undefined') {
  self.onmessage = ({ data: { id, text, lang } }) => {
    let lines = null;
    try { if (hljs.getLanguage(lang)) lines = splitHtmlLines(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value); } catch {}
    self.postMessage({ id, lines });
  };
}
