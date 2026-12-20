// Entry point: imports every part, then boots the page.
import { CACHE, LS, S, api } from './core.js';
import { LIVE } from './live.js';
import { applyHash, render } from './render.js';
import { loadPage } from './nav.js';
import { updateStatus } from './status.js';
import { TERM } from './terminal.js';
import { logoutLocal } from './cmd-misc.js';
import './lang.js';
import './caret.js';
import './layout.js';
import './tables.js';
import './pagewidth.js';
import './note.js';
import './code.js';
import './popups.js';
import './images.js';
import './palette.js';
import './cmd-pages.js';
import './keys.js';
import { applyPrefs, loadGlobalPrefs } from './prefs.js';
import { openCapture } from './capture.js';

(async () => {
  applyPrefs(); // caret + font: this browser's choice, else the last known site-wide one
  if (S.token && (S.needAuth || S.burnGate)) await loadPage();
  if (S.page?.current && S.rev == null) CACHE.put(S.slug, S.page);
  render();
  applyHash(true);
  if (!S.invalid && S.rev == null && !S.page?.meta?.b && !S.burnGate && !(S.needAuth && !S.token)) LIVE.connect(S.slug);
  loadGlobalPrefs();
  if (/[?&]capture(&|$)/.test(location.search) && S.token) openCapture(); // the installed app's "Quick capture" shortcut
  // the service worker: instant start and offline use (public/assets/sw.js)
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}), { once: true });
  if (S.token) {
    api('whoami').then((w) => {
      if (!w.authed) {
        logoutLocal('saved token was rejected, so you were logged out');
        LIVE.reconnect();
      } else if (w.user && w.user !== S.user) {
        S.user = w.user;
        LS.set('user', w.user);
        updateStatus();
        TERM.setPs1();
      }
    }).catch(() => {});
  }
})();
