// One-time links that carry a whole file between somebody's computer and a page, so Claude does not have to write
// the text out word by word (the MCP tools upload_file and download_file in mcp.js hand them out).
//
//   PUT /_/up/<code>     curl -T file       -> saves the file as the page the link was made for
//   GET /_/down/<code>   curl -o file       -> the page's text
//
// A link is for one page and one direction, works once, lasts five minutes, and acts for the user who asked for it.
// The codes are kept in the directory. A wrong code counts as a wrong login (guard.js).

import { HttpError, cfg, text, randomId, markOf } from './util.js';
import { login } from './guard.js';
import { roomCall, dirCall } from './rooms.js';
import { writePage } from './cli.js';

export const LINK_MINUTES = 5;

// kind: 'up' or 'down'. ticket: { user, slug, ... } -> the link
export async function makeLink(env, origin, kind, ticket) {
  const code = randomId(32);
  await dirCall(env, 'ticket-add', { code, ticket: { ...ticket, kind }, ms: LINK_MINUTES * 60_000 });
  return `${origin}/_/${kind}/${code}`;
}

const gone = () => new HttpError(404, 'this link does not work: it was used already, is older than 5 minutes, or was never made. Ask for a new one');

// path: what comes after "/_/"
export async function fileLink(request, env, path) {
  const [, kind, code] = /^(up|down)\/([a-z0-9]{32})$/.exec(path) || [];
  if (!kind) throw new HttpError(404, 'not found');
  if (request.method !== (kind === 'up' ? 'PUT' : 'GET')) throw new HttpError(405, 'method not allowed');
  const { ticket } = await dirCall(env, 'ticket-get', { code, kind });
  await login(env, request.headers.get('cf-connecting-ip'), 'link ' + code, ticket ? ticket.user : null);
  if (!ticket) throw gone();
  // the link is used up only once the file itself is fine, so a wrong file can be put right and sent again
  const content = kind === 'up' ? await fileText(request, cfg(env).maxFileKB) : '';
  if (!(await dirCall(env, 'ticket-take', { code, kind })).ticket) throw gone();
  return kind === 'up' ? save(env, ticket, content) : send(env, ticket);
}

async function save(env, { slug, user, lang, summary, mark, crlf }, content) {
  if (crlf) content = content.replace(/\n/g, '\r\n'); // the page has Windows line breaks: keep them, or every line would count as changed
  // mark: the text the page had when the link was made; without one the page did not exist yet
  const r = await writePage(env, slug, { content, lang, summary, ...(mark ? {} : { visibility: 'common' }) }, { author: user, claude: true, createOnly: !mark, ifMark: mark });
  const n = content.replace(/\n$/, '').split('\n').length;
  const what = r.unchanged ? 'already had exactly this text' : r.created ? 'created' : 'replaced (the old text is in its history)';
  return text(`${slug}: ${what}. ${n} line${n === 1 ? '' : 's'}, ${r.meta.s} bytes, saved as ${r.meta.l}\n`);
}

async function send(env, { slug, user, mark }) {
  const { page } = await roomCall(env, slug, 'read', { guest: false, as: user });
  if (!page || (await markOf(page.content)) !== mark) throw new HttpError(409, `${slug} changed since this link was made. Ask for a new one`);
  return text(page.content);
}

// The file as text. Refuses one that is too big (without reading the rest of it), empty, or not text.
async function fileText(request, maxKB) {
  const max = maxKB * 1024;
  const tooBig = () => new HttpError(413, `file too large: at most ${maxKB} KB`);
  if (Number(request.headers.get('content-length')) > max) throw tooBig();
  const parts = [];
  let size = 0;
  for (const reader = request.body?.getReader(); reader; ) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw tooBig();
    }
    parts.push(value);
  }
  if (!size) throw new HttpError(400, 'the file is empty');
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.length; }
  // Windows PowerShell's ">" writes UTF-16
  const kind = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  let s;
  try {
    s = new TextDecoder(kind, { fatal: true }).decode(bytes);
  } catch {
    s = '\0';
  }
  if (s.includes('\0')) throw new HttpError(415, 'not a text file (or not saved as UTF-8)');
  return s.replace(/\r\n/g, '\n'); // pages use plain line breaks; bash scripts need them too
}
