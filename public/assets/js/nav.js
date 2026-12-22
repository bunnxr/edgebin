// Navigation: go() between pages, loadPage() over the API, browser back/forward.
import { CACHE, PRIV, S, api, copy, enc, parseRef, toast, urlFor } from './core.js';
import { LIVE } from './live.js';
import { applyHash, render, updateHead } from './render.js';
import { closeOverlays } from './popups.js';
import { arrive, remember } from './place.js';

// Pages you're about to open are fetched while the pointer is on the link (or the palette row), so
// the click shows them at once. Kept in memory only: private pages never go into storage. Only for
// logged-in readers, whose reads never burn a burn-after-read page.
const MEM = new Map();
const inflight = new Set();
const memGet = (slug) => { const m = MEM.get(slug); return m && Date.now() - m.at < 60000 ? m : null; };
export function prefetch(ref) {
  const { slug, rev } = parseRef(String(ref || ''));
  if (!S.token || !slug || rev != null || slug === S.slug || memGet(slug) || inflight.has(slug)) return;
  inflight.add(slug);
  api('pages/' + enc(slug)).then((d) => {
    if (!d.current || d.meta.b) return;
    const page = { slug, content: d.content, meta: d.meta, current: true };
    MEM.set(slug, { page, at: Date.now() });
    if (MEM.size > 50) MEM.delete(MEM.keys().next().value);
    CACHE.put(slug, page);
  }).catch(() => {}).finally(() => inflight.delete(slug));
}
// links inside notes: a short hover (or a touch) is enough intent
let hoverT = null;
const internalRef = (a) => {
  if (!a || a.target === '_blank') return '';
  const href = a.getAttribute('href') || '';
  if (a.classList.contains('wiki')) return a.dataset.wiki || '';
  if (!href.startsWith('/') || href.startsWith('//') || /^\/(i|raw|api|assets)\//.test(href)) return '';
  try { return decodeURIComponent(href.slice(1).split(/[?#]/)[0]) || 'index'; } catch { return ''; }
};
document.addEventListener('pointerover', (e) => {
  const ref = internalRef(e.target.closest?.('a'));
  clearTimeout(hoverT);
  if (ref) hoverT = setTimeout(() => prefetch(ref), 60);
});
document.addEventListener('touchstart', (e) => { const ref = internalRef(e.target.closest?.('a')); if (ref) prefetch(ref); }, { passive: true });

// Swapping one page for the next crossfades in a blink where the browser can (View Transitions).
const quiet = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const heavy = () => (S.page?.content || '').length > 40000; // a big page is not worth photographing for a crossfade
let fade = null;
function swap(fn) {
  if (!document.startViewTransition || quiet() || document.hidden || heavy()) return fn();
  // the parts are named (.fading in app.css) only while the fade runs: a named part loses ClearType, which blurs all text on Windows
  const root = document.documentElement;
  root.classList.add('fading');
  const mine = (fade = document.startViewTransition(fn));
  const off = () => { if (fade === mine) root.classList.remove('fading'); };
  mine.finished.then(off, off);
  return mine;
}

export async function go(ref, { push = true, hash = '' } = {}) {
  const { slug, rev } = parseRef(ref);
  if (!slug) return toast('invalid page name: ' + ref, 'err');
  remember();
  closeOverlays();
  Object.assign(S, { slug, rev, page: null, doc: null, notFound: false, needAuth: false, burnGate: false, burned: false, invalid: false, loading: true });
  arrive(slug, hash);
  if (push) history.pushState(null, '', urlFor(slug, rev) + hash);
  const cached = rev == null ? memGet(slug) || CACHE.get(slug) : null;
  if (cached?.page) { S.page = cached.page; S.loading = false; }
  swap(render); // instant from the local copy when there is one
  window.scrollTo(0, 0);
  LIVE.connect(rev == null ? slug : null);
  await loadPage();
  S.loading = false;
  if (S.slug !== slug || S.rev !== rev) return;
  if (!S.doc) render(); // the room's welcome may have arrived first; it wins
  else updateHead();
  if (S.page?.meta?.b || S.needAuth) LIVE.connect(null);
  if (hash) applyHash(true);
}

export async function loadPage({ reveal = false } = {}) {
  const slug = S.slug;
  const rev = S.rev;
  try {
    // burn-after-read pages are only fetched when the reader asks (or when you're the owner)
    if (S.burnGate && !reveal && !S.token) return;
    if (rev != null && !S.token) { S.needAuth = true; S.page = null; return; } // older versions need a login
    const d = await api('pages/' + enc(slug) + (rev != null ? '@' + rev : ''));
    if (S.slug !== slug || S.rev !== rev) return;
    if (S.doc && d.current) {
      S.page = { ...(S.page || {}), slug, meta: S.page?.meta || d.meta, current: true };
    } else S.page = { slug: d.slug, content: d.content, meta: d.meta, current: d.current };
    if (S.page.meta.b && !S.token) S.burned = true;
    S.needAuth = S.burnGate = S.notFound = false;
    if (d.current && !d.meta.b) { CACHE.put(slug, { slug, content: d.content, meta: d.meta, current: true }); PRIV.put(slug, { slug, content: d.content, meta: d.meta, current: true }); }
  } catch (e) {
    if (S.slug !== slug) return;
    if (e.status === 404) {
      if (!S.doc) { S.notFound = true; S.page = null; }
      S.needAuth = false;
      S.burnGate = false;
      CACHE.drop(slug);
    } else if (e.status == null && rev == null && S.token && PRIV.get(slug)) {
      // no connection: show the copy of this private page kept on this device
      S.page = PRIV.get(slug).page;
      S.needAuth = S.burnGate = S.notFound = false;
    } else toast(e.message, 'err');
  }
}

window.addEventListener('popstate', () => {
  const ref = decodeURIComponent(location.pathname.slice(1)) || 'index';
  go(ref, { push: false, hash: location.hash });
});
