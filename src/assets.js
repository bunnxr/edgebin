// The browser app's ES modules (public/assets/js/*). The HTML shell gets an import map that adds
// ?v=<deploy> to each, so /assets/* can be cached forever and a deploy still loads fresh code.
// Add a new file here when you add one to public/assets/js/ (test/smoke.mjs checks this).

export const MODULES = [
  'doc.js',
  'diff.js',
  'js/registry.js',
  'js/core.js',
  'js/hl-extra.js',
  'js/lang.js',
  'js/caret.js',
  'js/layout.js',
  'js/live.js',
  'js/render.js',
  'js/nav.js',
  'js/place.js',
  'js/note.js',
  'js/note-select.js',
  'js/code.js',
  'js/popups.js',
  'js/tasks.js',
  'js/history.js',
  'js/flip.js',
  'js/help.js',
  'js/findbar.js',
  'js/capture.js',
  'js/zip.js',
  'js/pdf.js',
  'js/export.js',
  'js/todo-tools.js',
  'js/images.js',
  'js/status.js',
  'js/terminal.js',
  'js/palette.js',
  'js/folders.js',
  'js/cmd-pages.js',
  'js/cmd-folders.js',
  'js/cmd-misc.js',
  'js/keys.js',
  'js/smoothcaret.js',
  'js/undo.js',
  'js/tables.js',
  'js/html-paste.js',
  'js/clipboard.js',
  'js/pagewidth.js',
  'js/prefs.js',
  'js/main.js',
];

export function moduleTags(ver) {
  const imports = Object.fromEntries(MODULES.map((m) => [`/assets/${m}`, `/assets/${m}?v=${ver}`]));
  return (
    `<script type="importmap">${JSON.stringify({ imports })}</script>\n` +
    MODULES.map((m) => `<link rel="modulepreload" href="/assets/${m}?v=${ver}">`).join('\n') +
    `\n<script type="module" src="/assets/js/main.js?v=${ver}"></script>`
  );
}
