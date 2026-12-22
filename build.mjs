// Packs the browser app into three small files in public/assets/dist/ (git-ignored). Wrangler runs this by itself before
// `dev` and `deploy` ([build] in wrangler.toml) and again when a source file changes; `npm test` runs it too.
//   app.js   everything in public/assets/js/ plus doc.js, diff.js and md.js
//   app.css  app.css + fonts.css
//   hl.js    highlight.js with the languages we use and our extra colours: a script for the page and a background worker
// src/built.js holds each file's content hash. It goes in the URL (?v=), so a deploy only makes browsers download what changed.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const A = join(root, 'public/assets');
const opts = { bundle: true, minify: true, write: false, target: 'es2022', legalComments: 'none', logLevel: 'warning', absWorkingDir: root };
const [js, css, hl] = await Promise.all([
  build({ ...opts, format: 'esm', stdin: { contents: "import './md.js'; import './js/main.js';", resolveDir: A, sourcefile: 'bundle-entry.js' } }),
  build({ ...opts, external: ['/assets/*'], loader: { '.svg': 'dataurl' }, stdin: { contents: "@import './fonts/fonts.css'; @import './app.css';", resolveDir: A, sourcefile: 'bundle-entry.css', loader: 'css' } }),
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
