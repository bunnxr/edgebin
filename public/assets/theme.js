// Runs before anything is drawn: the chosen theme, font and page width (so nothing flashes), and a head start for the
// page's text and live connection, which would otherwise wait until the whole app has loaded.
// The server marks the script tag: data-early="<page>" = the text is not in this HTML (it needs a login), data-live="<page>" = open the live connection.
(function () {
  var d = document.documentElement, L, tok;
  try { if (window.name === 'eb-pin' || /[?&]pin(&|$)/.test(location.search)) d.classList.add('pin'); } catch (e) {}
  try {
    L = localStorage;
    var j = function (k) { try { return JSON.parse(L.getItem(k) || '{}') || {}; } catch (e) { return {}; } };
    tok = L.getItem('eb.token');
    var g = j('eb.gset'), m = tok ? j('eb.mset') : {};
    var t = L.getItem('eb.set.theme') || L.getItem('eb.theme') || m.theme || g.theme;
    if (t) {
      d.dataset.theme = t;
      var mt = document.querySelector('meta[name="theme-color"]');
      if (mt) mt.setAttribute('content', { light: '#f5f4f0', oled: '#000000' }[t] || '#242424');
    }
    var f = L.getItem('eb.set.font') || m.font || g.font;
    if (f && f !== 'default') d.dataset.font = f;
    var w = L.getItem('eb.set.width');
    if (w) d.style.setProperty('--page-w', w === 'full' ? '100%' : w + 'px');
  } catch (e) {}
  try {
    var s = document.currentScript.dataset, a = s.early, l = s.live;
    if (a && tok) {
      window.ebEarly = { path: 'pages/' + a, res: fetch('/api/pages/' + a, { headers: { authorization: 'Bearer ' + tok } }) }; // api() in core.js takes it
      window.ebEarly.res.catch(function () {});
    }
    if (l && (tok || !a)) window.ebSocket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/live/' + l); // live.js takes it
  } catch (e) {}
})();
