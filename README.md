# edgebin

A live notes app, pastebin and image host that runs entirely on Cloudflare's edge, with a UI
built for people who live in a terminal.

- **An open main page.** Anyone who visits `/` can type or paste there and come back to it
  later; no login needed. The site is branded **bunnxr** (`SITE_NAME`). Other pages show their
  own name in the header and tab.
- **Live editing with presence.** Every page is edited in place, not in a separate edit
  screen. Changes appear for everyone on the page as they type. Coloured name chips show who is
  here, and a tag marks the line each person is on. Edits save automatically; `ctrl+s` saves a
  revision.
- **Notes** (the default for new pages): a block editor.
  - Checklists: `[] `, or right-click a line → **Checklist**. `enter` adds the next item, `ctrl+enter`
    checks one. A checked item stays where it is and is struck through.
  - Lists, headings, quotes, code blocks and dividers, also via markdown shortcuts (`- `,
    `1. `, `# `, `> `, ` ``` `, `---`).
  - Select text and **right-click** for bold, italic, underline, strikethrough, code and
    highlight (or `ctrl+b`/`i`/`u`, `ctrl+shift+x`).
  - **Images show inline where you paste or drop them**, like a chat. They upload to R2 in the
    background.
  - Notes are stored as plain markdown, so `curl` and `/raw` still give readable text.
- **Code in any language.** Pick a language, or **⟲ detect** it. The editor colours the code as
  you type. Pasting code into an empty page detects the language and switches to it. The
  rendered **preview** opens in a pop-up only when you click it (`alt+p`): markdown, HTML
  (sandboxed), SVG, CSV as a table, JSON pretty-printed.
- **Named users.** Each person has their own token (`TOKEN_BUNNXR`, `TOKEN_SANJI`, …). The
  terminal prompt, status bar, presence chips, history and `ls -l` show who made each change.
- **One main page plus as many named pages as you want** (`/`, `/charlie`, `/notes/linux`, …).
  Open or create pages from a command palette (`ctrl+k`); `shift+enter` creates a page with the
  exact name you typed.
- **A real terminal** (press `` ` ``) with `ls`, `cd`, `cat`, `edit`, `mv`, `cp`, `rm`, `grep`,
  `history`, `diff`, `restore`, `set`, `detect`, `preview`, `who`, `login` and more. It has tab
  completion and history.
- **Pastebin features**: random short ids, syntax highlighting for about 30 languages, raw view,
  download, line links (`#L3-L5`), expiry (10m to 30d), burn after read, public, unlisted or
  private pages, 25 revisions per page with diff and restore, full-text grep and a JSON export.
- **curl-native**: `curl https://paste.you/page` returns plain text, and you can `POST` or `PUT`
  to create pages. `bin/ebin` wraps this into a small CLI.

---

## Why this stack (the "database" choice)

| Data | Where | Why |
|---|---|---|
| Pages and pastes | **Workers KV** | Replicated to every Cloudflare location. Hot reads come from the location nearest the reader, with no round trip to a central database. Pastes are written rarely and read often, which is exactly the pattern KV is built for. It also has native expiry, which covers "expires in 1h". |
| Images | **R2** | No egress fees. In front of it, the Worker caches every image at the edge as immutable (`max-age=1y`), so repeat views never reach R2. |
| Live editing + presence | **Durable Objects** (one per page, SQLite-backed, Free plan) | Puts everyone editing a page in one place, so edits are ordered and broadcast instantly. Uses the WebSocket Hibernation API: idle rooms leave memory (no duration billing) while connections stay open. |
| UI (HTML/JS/CSS) | **Workers Static Assets** | Served straight from the edge without running the Worker. |

**No access keys are needed.** The Worker reaches KV, R2 and the Durable Objects through
bindings, which Cloudflare authenticates itself. S3-style R2 access keys are only for external
tools such as rclone, and this project doesn't use them. The only secrets are your users'
tokens.

### How live editing works

- Each open page keeps a WebSocket to `/api/live/<page>`, handled by that page's room.
- **Notes** sync per block: a paragraph, checklist item or image is one unit, and the last
  writer wins on a block. The presence tags make clashes rare.
- **Code** syncs character ranges with operational transform. Two people typing in the same
  file at once both keep their keystrokes.
- If the connection drops, you keep typing. Edits are sent when it reconnects, and a heartbeat
  replaces connections that died silently.
- The room writes to KV at most every 30 s while people type, when the last person leaves, and
  on `ctrl+s`. Autosaves within 10 minutes of a revision's start update that revision in place,
  so history holds useful checkpoints without using up the Free plan's 1,000 KV writes a day.
  `ctrl+s` always starts a new revision.
- Writes from curl, the API, `restore` and settings also go through the room, so open editors
  update straight away.

### Caching layers

0. **Your browser**: every page you've opened is kept in local storage, so going back to it
   renders instantly. The room then sends the live version. Private pages are never cached.
1. **Static UI**: asset URLs carry the deploy id (`?v=…`) and `public/_headers` marks
   `/assets/*` immutable, so browsers keep them for a year and a deploy gets fresh URLs.
2. **KV edge cache**: each location keeps a page it has read for `KV_CACHE_TTL` seconds
   (default 60, minimum 30).
3. **Browser revalidation**: pages and raw views send ETags, so a reload of an unchanged page
   is an empty `304`.
4. **Immutable URLs**: old revisions (`/page@3`, `/raw/page@3`) and images (`/i/…`) are cached
   for a year.
5. **Edge Cache API** for images and for the page list (30 s). This layer **needs a custom
   domain**; on `*.workers.dev` the Cache API does nothing (everything still works, just with
   fewer cache hits).

Propagation: everyone with the page open sees changes as they're typed. A fresh visit or `curl`
reads KV, which can lag by up to the 30 s autosave plus the 60 s KV edge cache. The browser
then catches up through the room within a moment.

---

## What goes where

| Thing | Where it lives |
|---|---|
| Binding names (`KV`, `BUCKET`, `ROOMS`, `ASSETS`) | `wrangler.toml`: names only, no ids |
| KV namespace and R2 bucket | Created automatically on first deploy (Wrangler 4.45+ "automatic provisioning") |
| `ROOMS` Durable Object (live editing) | Created on deploy from the `[[migrations]]` entry in `wrangler.toml` |
| `TOKEN_BUNNXR`, `TOKEN_SANJI` (one per person) | Dashboard: **Secrets** |
| All other settings | Dashboard: **Variables** (optional) |

`wrangler.toml` sets `keep_vars = true`, so deploys **don't wipe** the variables you set in the
dashboard. Secrets are never touched by deploys.

---

## Setup

You need a Cloudflare account with **R2 enabled** (R2 → "Purchase R2" once; the free tier
covers 10 GB). For the custom domain, you also need a domain on Cloudflare.

### Step 1: Generate a token for each person

One per user. Any long random string works; run this once for bunnxr and once for sanji:

```bash
openssl rand -hex 32
```

Each person keeps their own in a password manager, types it once in the browser (`login`), and
uses it with curl or `ebin`. The part after `TOKEN_` in the secret's name is the name they show
up as.

### Step 2: Deploy (pick one)

**A) Dashboard only, from GitHub (no local tools)**

1. Push this folder to a GitHub repo (it can be private).
2. Dashboard → **Workers & Pages** → **Create** → **Import a repository** → choose the repo.
3. Keep the defaults (deploy command `npx wrangler deploy`) → **Save and Deploy**.
   The first build creates the KV namespace and R2 bucket for you, named with the `edgebin`
   prefix. Every later `git push` redeploys.
   If a build ever complains about provisioning, run option B once from your machine; after
   that the resources stay linked.

**B) From your terminal**

```bash
npm install
npx wrangler login
npx wrangler deploy        # creates the KV namespace + R2 bucket on first run
```

Wrangler may write the new resource ids back into your local `wrangler.toml`. They're
identifiers, not credentials, but you can delete those lines; the resources stay linked to the
Worker either way.

### Step 3: Add the secret and variables in the dashboard

Dashboard → **Workers & Pages** → **edgebin** → **Settings** → **Variables and Secrets** → **+ Add**

| Name | Type | Value |
|---|---|---|
| `TOKEN_BUNNXR` | **Secret** | bunnxr's token from step 1 (at least 8 characters, ideally 64; quotes and spaces around it are ignored) |
| `TOKEN_SANJI` | **Secret** | sanji's token. Add `TOKEN_<NAME>` for anyone else later |
| `SITE_NAME` | Text | Shown top-left and as the tab title on the main page (default `bunnxr`) |
| `GUEST_UPLOAD_MB` | Text | Image size limit for guests pasting on the main page (default `12`, `0` turns guest uploads off) |
| `DEFAULT_VISIBILITY` | Text | `public`, `unlisted` (default) or `private`, for new pastes |
| `MAX_UPLOAD_MB` | Text | Image size limit (default `25`) |
| `MAX_PAGE_KB` | Text | Page size limit (default `2048`) |
| `MAX_REVISIONS` | Text | Revisions kept per page (default `25`, `0` disables history) |
| `KV_CACHE_TTL` | Text | Seconds a location caches a page (default `60`, min `30`) |
| `HLJS_URL` | Text | Syntax highlighter URL. `off` disables it; see Hardening |
| `ADMIN_TOKEN` | Secret | Optional, older setup: still logs in, as `root` (or `ADMIN_NAME`) |

Click **Deploy** after adding them. Variables apply to new requests within seconds.

> Builds also have a separate **Build variables** section. Don't put the token there; it
> belongs under *Variables and Secrets*.

### Step 4: Add a custom domain (recommended)

**edgebin** → **Settings** → **Domains & Routes** → **+ Add** → **Custom domain**, for example
`paste.example.com`. Cloudflare creates the DNS record and certificate. This also turns on the
edge Cache API layer.

### Step 5: Check the bindings

**edgebin** → **Settings** → **Bindings** should list `KV` (KV namespace), `BUCKET` (R2 bucket),
`ROOMS` (Durable Object), `ASSETS` and `CF_VERSION_METADATA`. Then open your domain and start
typing on the main page. To edit other pages, press `` ` ``, type `login` and paste your token;
the prompt changes to `bunnxr@bunnxr:~#` (or `sanji@…`).

---

## Using it

### Keys

| Key | Action |
|---|---|
| `ctrl+k` / `/` | Command palette: pages, images, commands. `Tab` switches tabs; `shift+enter` creates a page |
| `` ` `` or `ctrl+`` ` | Terminal |
| `e` / `n` / `g` | Jump into the editor / new page / home |
| `r` / `y` / `h` / `w` | Raw / copy link / history / wrap long lines |
| `ctrl+s` | Save a revision now (edits also save live) |
| `alt+p` | Preview a code page (pop-up; `esc` closes) |
| notes: `enter` · `tab` · `backspace` | New item / indent / at the start of a line: merge or end the list |
| notes: `ctrl+enter` | Check / uncheck a checklist item |
| notes: right-click a selection | Bold, italic, underline, strikethrough, code, highlight |
| notes: right-click a line | Turn it into a checklist, list, heading, quote or code block; add an image or divider |

In code, click a line number to link to it; shift+click selects a range (`#L3-L9`).
`[[page]]` makes a wiki link.

### Terminal

```
ls [-l] [prefix]        cd <page> | .. | ~       cat [page]        new [name]
edit [page]             w (save a revision)      rm <page> [-f]    mv [from] <to>   cp [from] <to>
history [page]          diff <rev> [rev2]        restore <rev>     grep <text>
set lang py | set lang note | set vis private | set exp 1d | set burn on | set title …
detect  preview  who  upload  images  rmimg <id.ext>  raw  url  dl  stat  curl  export  theme
login  logout  whoami  help
```

### curl

```bash
export EDGEBIN_TOKEN=...   # your own token (TOKEN_<NAME>)
curl https://paste.example.com/notes/linux                           # plain text for curl/wget
curl -H "Authorization: Bearer $EDGEBIN_TOKEN" --data-binary @log.txt "https://paste.example.com/?exp=1d"
curl -H "Authorization: Bearer $EDGEBIN_TOKEN" -T nginx.conf "https://paste.example.com/configs/nginx?lang=nginx&vis=private"
curl -H "Authorization: Bearer $EDGEBIN_TOKEN" --data-binary @shot.png https://paste.example.com/api/upload
```

Query options: `lang`, `vis` (`public|unlisted|private`), `exp` (`10m`, `1h`, `1d`, `1w`, `never`),
`burn=1`, `title`.

### `bin/ebin`

```bash
cp bin/ebin ~/.local/bin/ && export EDGEBIN_URL=https://paste.example.com EDGEBIN_TOKEN=...
echo hi | ebin                 # random paste, URL copied to clipboard
ebin deploy.sh                 # language picked from the extension
ebin -n notes/todo todo.md     # named page
ebin -e 1h -p private x.txt    # expiring, private
ebin -b secret.txt             # burn after read
ebin -i screenshot.png         # image -> link
ebin -g notes/todo             # print a page
```

### JSON API

| Method and path | What it does |
|---|---|
| `GET /api/pages` | List pages (guests see only public ones) |
| `GET /api/pages/<page>[@rev]` | Read a page |
| `PUT /api/pages/<page>` | Write a page. Body `{content, lang, visibility, expires, burn, title, baseRev, createOnly}` |
| `POST /api/pages` | Create a random-id page |
| `DELETE /api/pages/<page>` | Delete a page |
| `GET /api/history/<page>` | List revisions |
| `POST /api/move`, `POST /api/copy` | Body `{from, to}` |
| `GET /api/grep?q=` | Full-text search |
| `POST /api/upload?name=` | Upload an image (raw body) |
| `GET /api/images` | List images |
| `DELETE /api/images/<id.ext>` | Delete an image |
| `GET /api/export` | Download everything as JSON |
| `GET /api/whoami` | Which user your token belongs to (`{authed, user}`) |
| `GET /api/live/<page>` | WebSocket for live editing; first message `{t:"hello", token}` |

All writes need `Authorization: Bearer <your token>`. The one exception: guests can upload
images (up to `GUEST_UPLOAD_MB`) for the open main page, and edit the main page live.

---

## Free-tier budget

The Workers Free plan includes, per day: **100,000 KV reads, 1,000 KV writes, 1,000 deletes and
1,000 lists**, plus 1 GB of KV storage. A live autosave costs 1 KV write (2 or 3 when it starts a
new revision). Rooms autosave at most every 30 s per page, so about 4 hours of non-stop typing a
day fits. Reads are mostly served from the edge cache.

Durable Objects on the Free plan include 100,000 requests a day (20 WebSocket messages count as
one request) and 13,000 GB-s of duration. Hibernation keeps idle rooms from counting against
duration. If you outgrow this, the $5/month Workers Paid plan removes the daily caps.

## Hardening (optional)

- **Self-host the highlighter**: `npm run vendor:hljs`, commit `public/assets/vendor/`, and set
  `HLJS_URL=/assets/vendor/highlight.min.js`. Then the page loads no third-party scripts.
- **Rate-limit the API**: Security → WAF → Rate limiting rule on `/api/*` (for example 60
  requests/min per IP).
- The token lives in your browser's localStorage. Run `logout` on shared machines.
- **The main page is open to everyone**, including for images. Anyone can wipe it, but
  `history` and `restore` bring it back. Set `GUEST_UPLOAD_MB=0` if strangers start using it as
  an image host, and consider a WAF rate limit on `/api/upload` and `/api/live/*`.
- Burn-after-read pages never put content in the HTML, so chat link previews (Slack, Discord)
  can't burn them by accident. Owners viewing their own burn page don't burn it either.

## Local development

```bash
cp .dev.vars.example .dev.vars      # local-only user tokens, git-ignored
npx wrangler dev                    # http://localhost:8787 with local KV/R2/Durable Objects
npm test                            # OT fuzz + note round-trips, then API tests on a mock runtime
npm run test:live                   # real WebSocket tests against a running `wrangler dev`
npm run preview:mock                # UI preview without wrangler (no live editing)
```

## Layout

```
wrangler.toml          bindings by name only; no ids or secrets
src/index.js           router, HTML shell + boot data, caching, curl shortcuts, JSON API
src/room.js            live rooms (Durable Object): sync, presence, autosave to KV
src/store.js           pages and revisions on KV
src/images.js          uploads on R2 (sniffs the real file type) + edge-cached serving
src/util.js            config from env, per-user tokens (constant-time), slugs
public/shell.html      HTML shell (the Worker injects page data so first paint needs no extra request)
public/_headers        immutable caching for /assets/*
public/assets/app.js   UI: live note + code editors, presence, palette, terminal
public/assets/doc.js   shared with the Worker: note blocks <-> markdown, OT for code
public/assets/md.js    small, safe markdown renderer (raw HTML is always escaped)
public/assets/app.css  styles (dark and light themes)
bin/ebin               CLI helper
test/                  OT fuzz, mock runtime + smoke tests, live WebSocket tests, preview server
```
