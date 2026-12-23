// Packs the browser app into three small files in public/assets/dist/ (git-ignored). Wrangler runs this by itself before
// `dev` and `deploy` ([build] in wrangler.toml) and again when a source file changes; `npm test` runs it too.
//   app.js   everything in public/assets/js/ plus doc.js, diff.js and md.js
//   app.css  app.css + fonts.css + the page backgrounds (backgrounds/list.js, their pictures are packed in)
//   hl.js    highlight.js with the languages we use and our extra colours: a script for the page and a background worker
// src/built.js holds each file's content hash. It goes in the URL (?v=), so a deploy only makes browsers download what changed.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BACKGROUNDS, TODO_BACKGROUND } from './public/assets/backgrounds/list.js';

const root = dirname(fileURLToPath(import.meta.url));
const A = join(root, 'public/assets');
const opts = { bundle: true, minify: true, write: false, target: 'es2022', legalComments: 'none', logLevel: 'warning', absWorkingDir: root };
// One page background (js/background.js sets data-bg on the body). It is the page's own background, not an element: a fixed
// element behind the text costs the text its ClearType. Phones have no ClearType and iOS ignores "fixed" here, so there it
// is a fixed layer after all. Never in the OLED theme (black stays black), the pin window or print.
const backgroundCss = ({ id }) => {
  const on = `html:not(.pin):not([data-theme='oled']) body[data-bg='${id}']`;
  const light = `html[data-theme='light']:not(.pin) body[data-bg='${id}']`;
  // the to-do default is packed into the css, so it is there at once; the others are only downloaded by a page that shows them
  const pic = (name) => {
    if (id === TODO_BACKGROUND) return `url(./backgrounds/${id}/${name}.svg)`;
    const v = createHash('sha256').update(readFileSync(join(A, `backgrounds/${id}/${name}.svg`))).digest('hex').slice(0, 12);
    return `url(/assets/backgrounds/${id}/${name}.svg?v=${v})`;
  };
  return `@media screen {
    ${on} { background: var(--bg) ${pic('wide-dark')} center bottom / cover no-repeat fixed; }
    ${light} { background-image: ${pic('wide-light')}; }
    @media (max-aspect-ratio: 1/1) { ${on} { background-image: ${pic('tall-dark')}; } ${light} { background-image: ${pic('tall-light')}; } }
    @media (pointer: coarse) {
      ${on} { background-attachment: scroll; background-size: 0 0; }
      ${on}::before { content: ''; position: fixed; z-index: -1; left: 0; right: 0; bottom: 0; height: 100lvh; pointer-events: none; background: inherit; background-size: cover; }
    }
  }`;
};
const [js, css, hl] = await Promise.all([
  build({ ...opts, format: 'esm', stdin: { contents: "import './md.js'; import './js/main.js';", resolveDir: A, sourcefile: 'bundle-entry.js' } }),
  build({ ...opts, external: ['/assets/*'], loader: { '.svg': 'dataurl' }, stdin: { contents: "@import './fonts/fonts.css'; @import './app.css';\n" + BACKGROUNDS.map(backgroundCss).join('\n'), resolveDir: A, sourcefile: 'bundle-entry.css', loader: 'css' } }),
  build({ ...opts, format: 'iife', entryPoints: [join(A, 'js/hl-entry.js')], banner: { js: '/* highlight.js 11 (BSD-3-Clause, highlightjs.org) */' } }),
]);
// only touch a file when it really changed, so watchers do not run in circles
const put = (file, data) => { try { if (readFileSync(file).equals(Buffer.from(data))) return; } catch {} writeFileSync(file, data); };
mkdirSync(join(A, 'dist'), { recursive: true });
const hashes = {};
for (const [name, r] of [['app.js', js], ['app.css', css], ['hl.js', hl]]) {
  const out = r.outputFiles[0].contents;
  put(join(A, 'dist', name), out);
  hashes[name] = createHash('sha256').update(out).digest('hex').slice(0, 12);
}
put(join(root, 'src/built.js'), `// made by build.mjs, do not edit\nexport const BUILT = ${JSON.stringify(hashes)};\n`);
