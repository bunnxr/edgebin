// How fast is the app?  node test/perf.mjs   (needs `npm run dev` on :8787, Chrome and openssl; not part of npm test)
// Opens pages in headless Chrome like a mid-range phone on 4G (CPU 4x slower, 60 ms, 9 Mbit/s) through a small HTTP/2 +
// brotli proxy, because `wrangler dev` serves neither and Cloudflare does both. Makes its own pages under
// bunny/zz-perf/ and deletes them again. Compare runs on the same machine only; the median of 3 is printed.
import { spawn, execFileSync } from 'node:child_process';
import { createSecureServer } from 'node:http2';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { brotliCompressSync, constants } from 'node:zlib';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DEV = Number(process.env.DEV_PORT || 8787);
const PORT = 8443;
const CDP = 9397;
const HERE = `https://localhost:${PORT}`;
const TOK = readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8').match(/TOKEN_BUNNXR\s*=\s*"?([^"\r\n]*)/)[1];
const CHROME = process.env.CHROME || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
const dir = mkdtempSync(join(tmpdir(), 'eb-perf-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the proxy
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
const packed = new Map();
const srv = createSecureServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')), allowHTTP1: true }, (req, res) => {
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !k.startsWith(':') && k !== 'accept-encoding'));
  headers.host = `localhost:${DEV}`;
  const up = httpRequest({ port: DEV, host: '127.0.0.1', method: req.method, path: req.url, headers }, (r) => {
    const parts = [];
    r.on('data', (c) => parts.push(c)).on('end', () => {
      let body = Buffer.concat(parts);
      const h = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding'].includes(k)));
      if (body.length > 500 && /text|json|javascript|svg/.test(h['content-type'] || '')) {
        const key = req.url + body.length;
        const asset = req.url.startsWith('/assets/');
        const br = (asset && packed.get(key)) || brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
        if (asset) packed.set(key, br);
        body = br;
        h['content-encoding'] = 'br';
      }
      res.writeHead(r.statusCode, h);
      res.end(body);
    });
  });
  up.on('error', () => { try { res.writeHead(502); res.end(); } catch {} });
  req.pipe(up);
});
srv.on('upgrade', (req, sock) => {
  const up = connect(DEV, '127.0.0.1', () => {
    up.write(`GET ${req.url} HTTP/1.1\r\n` + Object.entries({ ...req.headers, host: `localhost:${DEV}`, origin: `http://localhost:${DEV}` }).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
    up.pipe(sock).pipe(up);
  });
  up.on('error', () => sock.destroy());
  sock.on('error', () => up.destroy());
});
await new Promise((r) => srv.listen(PORT, r));

// ---- pages to open
const put = (p, b, method = 'PUT') => fetch(`http://localhost:${DEV}/api/pages/${p}`, { method, headers: { authorization: 'Bearer ' + TOK, 'content-type': 'application/json' }, body: b && JSON.stringify(b) });
const F = 'bunny/zz-perf/';
const script = (n) => Array.from({ length: n }, (_, i) => [`# step ${i}: copy the files`, `function Copy-Step${i} {`, '  param([string]$From, [int]$Tries = 3)', `  if (Test-Path "$From\\${i}") { Write-Host "copying $($From) ${i}" -ForegroundColor Cyan }`, '}', ''][i % 6]).join('\n');
const note = (n) => Array.from({ length: n }, (_, i) => [`## Part ${i}`, `Some **bold** words and a [link](https://example.com/${i}) in line ${i}, long enough to look like writing.`, `- [ ] task number ${i}`, `- a bullet with \`code\` ${i}`][i % 4]).join('\n\n');
const PAGES = { note: ['md', note(80)], 'long-note': ['md', note(700)], script: ['powershell', script(300)], 'long-script': ['powershell', script(5000)] };

// ---- the browser
const ch = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + CDP, '--no-first-run', '--ignore-certificate-errors', '--user-data-dir=' + join(dir, 'chrome'), 'about:blank'], { stdio: 'ignore' });
let code = 0;
const finish = async (c) => {
  code = c;
  await Promise.all(Object.keys(PAGES).map((p) => put(F + p, undefined, 'DELETE').catch(() => {})));
  ch.kill();
  await sleep(400);
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {}
  process.exit(code);
};
setTimeout(() => { console.log('gave up after 110 s'); finish(1); }, 110_000);
try {
  await Promise.all(Object.entries(PAGES).map(([p, [lang, content]]) => put(F + p, { lang, content })));
  let tab;
  for (let i = 0; i < 40 && !tab; i++) { await sleep(200); try { tab = (await (await fetch(`http://127.0.0.1:${CDP}/json`)).json()).find((x) => x.type === 'page'); } catch {} }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const wait = new Map();
  let net = { n: 0, bytes: 0 };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { wait.get(m.id)?.(m.result || {}); wait.delete(m.id); }
    else if (m.method === 'Network.loadingFinished') { net.n++; net.bytes += m.params.encodedDataLength; }
    else if (m.method === 'Runtime.exceptionThrown') console.log('page error:', m.params.exceptionDetails.exception?.description);
  };
  const c = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expression) => { const r = await c('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) console.log('eval:', r.exceptionDetails.exception?.description); return r.result?.value; };
  for (const d of ['Runtime', 'Page', 'Network']) await c(d + '.enable');
  await c('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await c('Emulation.setFocusEmulationEnabled', { enabled: true });
  await c('Page.navigate', { url: HERE + '/robots.txt' });
  await sleep(700);
  await ev(`localStorage.setItem('eb.token',${JSON.stringify(TOK)});localStorage.setItem('eb.user','bunnxr')`);
  // notes when things appear, from inside the page
  await c('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{const T=window.__t={long:0};new PerformanceObserver(l=>{for(const e of l.getEntries())T.long+=e.duration}).observe({type:'longtask',buffered:true});
    const look=()=>{const n=performance.now();const has=document.querySelector('.note .blk .txt, .ced textarea');
      if(has&&!T.text)T.text=n;if(!T.edit&&document.querySelector('.note.editable, .ced:not(.ro)'))T.edit=n;
      if(!T.colour&&document.querySelector('.chl [class^=hljs-]'))T.colour=n;requestAnimationFrame(look)};requestAnimationFrame(look)})()` });
  await c('Network.emulateNetworkConditions', { offline: false, latency: 60, downloadThroughput: 9e6 / 8, uploadThroughput: 4e6 / 8 });
  await c('Emulation.setCPUThrottlingRate', { rate: 4 });

  const med = (L) => L.sort((a, b) => a - b)[L.length >> 1];
  const table = {};
  const only = process.argv[2];
  for (const p of Object.keys(PAGES)) {
    if (only && only !== p) continue;
    for (const kind of ['first visit', 'again']) {
      const runs = [];
      for (let i = 0; i < 3; i++) {
        if (kind === 'first visit') await c('Network.clearBrowserCache');
        await ev(`for(const k of Object.keys(localStorage))if(/^eb\\.p?doc/.test(k))localStorage.removeItem(k)`);
        net = { n: 0, bytes: 0 };
        await c('Page.navigate', { url: `${HERE}/${F}${p}?${kind}${i}` });
        const code_ = p.includes('script');
        for (let k = 0; k < 80; k++) { await sleep(100); if (await ev(`!!(window.__t&&__t.edit${code_ ? '&&__t.colour' : ''})`)) break; }
        await sleep(500);
        runs.push({ ...(await ev('__t')), fcp: await ev(`performance.getEntriesByName('first-contentful-paint')[0]?.startTime`), n: net.n, kb: net.bytes / 1024 });
      }
      const m = (k) => Math.round(med(runs.map((r) => r[k] ?? NaN)));
      table[`${p}, ${kind}`] = { 'first paint': m('fcp'), 'text shown': m('text'), editable: m('edit'), coloured: p.includes('script') ? m('colour') : '', 'busy ms': m('long'), requests: m('n'), KB: m('kb') };
    }
    // typing: how long one key keeps the browser busy
    const type = await ev(`(async()=>{const t=document.querySelector('.ced textarea')||[...document.querySelectorAll('.note .txt')].at(-3);t.focus();const L=[];
      for(let i=0;i<12;i++){const a=performance.now();document.execCommand('insertText',false,'x');await new Promise(r=>requestAnimationFrame(()=>setTimeout(r)));L.push(performance.now()-a);await new Promise(r=>setTimeout(r,40))}
      return L.sort((a,b)=>a-b)[6]})()`);
    table[`${p}, again`]['key ms'] = Math.round(type);
  }
  console.table(table);
  await finish(0);
} catch (e) {
  console.log(e);
  await finish(1);
}
