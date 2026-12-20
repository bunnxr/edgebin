// Global keyboard shortcuts, paste/drop anywhere, and the unsaved-edits warning on leaving.
import { S, canUpload, copy, h, isTodoSlug, rawUrl, urlFor } from './core.js';
import { LIVE, canEdit } from './live.js';
import { ED } from './render.js';
import { go } from './nav.js';
import { closeCtx, ctxEl, openPreview, startEdit } from './popups.js';
import { uploadFiles } from './images.js';
import { TERM } from './terminal.js';
import { CMDS, shortcut } from './registry.js';
import { openHelp } from './help.js';
import { PAL } from './palette.js';
import { openFind } from './findbar.js';
import { openCapture } from './capture.js';

// caps lock twice in a row opens (or closes) the terminal; two presses leave the caps lock state as it was
let lastCaps = 0;
document.addEventListener('keydown', (e) => {
  if (e.key === 'CapsLock') {
    if (e.repeat) return;
    const now = performance.now();
    if (now - lastCaps < 450) { lastCaps = 0; TERM.toggle(); } else lastCaps = now;
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  // ctrl+space (Control+Space on a Mac too, not ⌘) also opens / closes the palette
  const ctrlSpace = e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.code === 'Space' || e.key === ' ');
  if (ctrlSpace || (mod && (k === 'k' || (k === 'p' && !e.shiftKey && !e.altKey && !PAL.isOpen())))) {
    e.preventDefault();
    PAL.isOpen() ? PAL.close() : PAL.open('pages');
    return;
  }
  if (mod && !e.altKey && !e.shiftKey && k === 'f') { e.preventDefault(); openFind(); return; } // find in this page
  if (e.ctrlKey && e.altKey && !e.shiftKey && (k === 'n' || e.code === 'KeyN')) { e.preventDefault(); openCapture(); return; } // quick capture
  if (e.ctrlKey && (e.key === '`' || e.code === 'Backquote')) { e.preventDefault(); TERM.toggle(); return; }
  if (e.altKey && k === 'p' && S.doc?.kind === 'code') { e.preventDefault(); openPreview(); return; }
  if (PAL.isOpen() || document.querySelector('.modal-back')) return;
  if (e.key === 'Escape' && ctxEl) { closeCtx(); return; }
  const a = document.activeElement;
  const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
  if (mod && k === 's' && !typing) { e.preventDefault(); if (canEdit()) LIVE.save(); return; }
  // undo / redo when the focus is outside the text (an image, a multi-line selection, the page)
  if (mod && !e.altKey && (k === 'z' || k === 'y') && !typing && !e.defaultPrevented && canEdit() && ED?.undo) { e.preventDefault(); k === 'y' || e.shiftKey ? ED.redo() : ED.undo(); return; }
  // escape closes the terminal when it is open (inside a note only if nothing there used the key)
  if (e.key === 'Escape' && TERM.isOpen() && !mod && !e.altKey && (!typing || (a.isContentEditable && !e.defaultPrevented))) { e.preventDefault(); TERM.close(); return; }
  if (typing || mod || e.altKey) return;
  if (autoType(e)) return;
  if (a && a.closest?.('.blk.t-img, .blk.t-hr')) return;
  switch (e.key) {
    case '`': case '~': e.preventDefault(); TERM.toggle(); break;
    case ':': e.preventDefault(); TERM.open(); break;
    case '/': e.preventDefault(); PAL.open('pages'); break;
    case 'e': e.preventDefault(); startEdit(); break;
    case 'n': e.preventDefault(); PAL.open('new'); break;
    case 'g': e.preventDefault(); go('index'); break;
    case 'r': if (S.page) window.open(rawUrl(), '_blank'); break;
    case 'y': copy(location.origin + urlFor(S.slug, S.rev), 'link copied'); break;
    case 'h': TERM.open(); TERM.run('history'); break;
    case 'w': CMDS.wrap.run([]); break;
    case '?': openHelp(); break;
  }
});

// Start typing with nothing focused and it goes into the page: on a to-do page into the "Add a task" line,
// on another note you can edit (logged in) at the end of the note. The key then lands in the field we focus here.
// The one-key shortcuts below still win on ordinary notes, so e, n, g, r, y, h, w, /, :, ? and the backtick keep working there.
const SHORTCUT_KEYS = new Set(['e', 'n', 'g', 'r', 'y', 'h', 'w', '/', ':', '?', '`', '~']);
function autoType(e) {
  if (e.isComposing || e.key.length !== 1 || e.key === ' ' || !S.token || !canEdit() || TERM.isOpen() || ED?.kind !== 'note') return false;
  if (isTodoSlug(S.slug)) {
    if (e.key === '`' || e.key === '~') return false; // the terminal key
    const q = document.querySelector('.qadd');
    if (!q) return false;
    q.focus();
    return true;
  }
  if (SHORTCUT_KEYS.has(e.key)) return false;
  ED.focus();
  return true;
}

// paste an image anywhere outside an editor -> into the page (if you can edit it), else upload
// and copy the link: an instant image host
document.addEventListener('paste', (e) => {
  const a = document.activeElement;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return;
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (files.length && canUpload()) { e.preventDefault(); uploadFiles(files); return; }
  // text pasted with nothing focused: into the page (see autoType above)
  const text = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
  if (!text.trim() || !S.token || !canEdit() || TERM.isOpen() || document.querySelector('.modal-back') || PAL.isOpen() || ED?.kind !== 'note') return;
  if (isTodoSlug(S.slug)) {
    const q = document.querySelector('.qadd');
    if (!q) return;
    e.preventDefault();
    q.focus();
    document.execCommand('insertText', false, text.replace(/\s*\n\s*/g, ' ').trim()); // one line: it is a single task
  } else {
    e.preventDefault();
    ED.focus();
    // hand the same paste to the note's own paste handling (blocks, links, rich text)
    document.activeElement?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: e.clipboardData, bubbles: true, cancelable: true }));
  }
});
document.addEventListener('dragover', (e) => { if (canUpload() && e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  if (!canUpload()) return;
  const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (files.length) { e.preventDefault(); uploadFiles(files); }
});
window.addEventListener('beforeunload', (e) => {
  ED?.flushAll?.();
  if (LIVE.unsent()) { e.preventDefault(); e.returnValue = ''; }
});

shortcut('Everywhere', 'ctrl+space / ctrl+k', 'Command palette: open pages, images, commands');
shortcut('Everywhere', '/', 'Search pages (when you are not typing)');
shortcut('Everywhere', '`', 'Open or close the terminal');
shortcut('Everywhere', 'ctrl+`', 'Open or close the terminal (also while typing)');
shortcut('Everywhere', 'caps lock', 'Press twice quickly to open or close the terminal');
shortcut('Everywhere', 'esc', 'Close the terminal, the find bar or a pop-up');
shortcut('Everywhere', '?', 'This help window');
shortcut('Everywhere', 'ctrl+f', 'Find in this page');
shortcut('Everywhere', 'ctrl+alt+n', 'Quick capture: add a line to the todo page from anywhere');
shortcut('Everywhere', 'e', 'Edit this page (jump into the editor)');
shortcut('Everywhere', 'n', 'New page');
shortcut('Everywhere', 'g', 'Go to the main page');
shortcut('Everywhere', 'r', 'Open the raw text in a new tab');
shortcut('Everywhere', 'y', 'Copy the link to this page');
shortcut('Everywhere', 'h', 'Show this page\'s history (in the terminal)');
shortcut('Everywhere', 'w', 'Wrap long lines (code pages)');
shortcut('Everywhere', 'ctrl+s', 'Save a revision now (changes already save live)');
shortcut('Everywhere', 'ctrl+z / ctrl+y', 'Undo / redo your own edits (ctrl+shift+z also redoes)');
shortcut('Everywhere', 'alt+p', 'Preview a code page: markdown, HTML, CSV, JSON, SVG');
shortcut('Everywhere', 'ctrl+shift+v', 'Paste as plain text');
shortcut('Everywhere', 'start typing', 'With nothing focused: on a to-do page the text goes into "Add a task"; on a note, at its end (e, n, g… stay shortcuts on notes)');
