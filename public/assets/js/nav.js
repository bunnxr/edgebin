// Navigation: go() between pages, loadPage() over the API, browser back/forward.
import { CACHE, S, api, copy, enc, parseRef, toast, urlFor } from './core.js';
import { LIVE } from './live.js';
import { applyHash, render, updateHead } from './render.js';
import { closeOverlays } from './popups.js';

export async function go(ref, { push = true, hash = '' } = {}) {
  const { slug, rev } = parseRef(ref);
  if (!slug) return toast('invalid page name: ' + ref, 'err');
  closeOverlays();
  Object.assign(S, { slug, rev, page: null, doc: null, notFound: false, needAuth: false, burnGate: false, burned: false, invalid: false, loading: true });
  if (push) history.pushState(null, '', urlFor(slug, rev) + hash);
  const cached = rev == null ? CACHE.get(slug) : null;
  if (cached?.page) { S.page = cached.page; S.loading = false; }
  render(); // instant from the local copy when there is one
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
    const d = await api('pages/' + enc(slug) + (rev != null ? '@' + rev : ''));
    if (S.slug !== slug || S.rev !== rev) return;
    if (S.doc && d.current) {
      S.page = { ...(S.page || {}), slug, meta: S.page?.meta || d.meta, current: true };
    } else S.page = { slug: d.slug, content: d.content, meta: d.meta, current: d.current };
    if (S.page.meta.b && !S.token) S.burned = true;
    S.needAuth = S.burnGate = S.notFound = false;
    if (d.current && !d.meta.b) CACHE.put(slug, { slug, content: d.content, meta: d.meta, current: true });
  } catch (e) {
    if (S.slug !== slug) return;
    if (e.status === 404) {
      if (!S.doc) { S.notFound = true; S.page = null; }
      S.needAuth = false;
      S.burnGate = false;
      CACHE.drop(slug);
    } else toast(e.message, 'err');
  }
}

window.addEventListener('popstate', () => {
  const ref = decodeURIComponent(location.pathname.slice(1)) || 'index';
  go(ref, { push: false, hash: location.hash });
});
