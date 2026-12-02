// Local preview without wrangler:  node test/serve.mjs  ->  http://localhost:8787
// (Uses the mock runtime. For the real thing use `npx wrangler dev`.)
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { readFile } from 'node:fs/promises';
import worker from '../src/index.js';
import { makeEnv, makeCtx } from './mock-runtime.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = makeEnv(join(root, 'public'), { ADMIN_TOKEN: process.env.ADMIN_TOKEN || 'test-token-0123456789abcdef' });
const port = Number(process.env.PORT || 8787);
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

http.createServer(async (req, res) => {
  const url = `http://localhost:${port}${req.url}`;
  // emulate the asset layer: existing files under /assets are served without the Worker
  if (req.url.startsWith('/assets/')) {
    try {
      const p = join(root, 'public', decodeURIComponent(new URL(url).pathname));
      const body = await readFile(p);
      res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' });
      return res.end(body);
    } catch {}
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body, duplex: 'half' });
  const ctx = makeCtx();
  const r = await worker.fetch(request, env, ctx);
  const headers = {};
  r.headers.forEach((v, k) => { headers[k] = v; });
  res.writeHead(r.status, headers);
  res.end(r.body ? Buffer.from(await r.arrayBuffer()) : undefined);
  ctx.flush();
}).listen(port, () => console.log(`edgebin mock on http://localhost:${port}  (token: ${env.ADMIN_TOKEN})`));
