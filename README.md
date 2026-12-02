# edgebin

A pastebin, notes wiki and image host that runs entirely on Cloudflare's edge, with a UI built
for people who live in a terminal.

- **One main page plus as many named pages as you want** (`/`, `/charlie`, `/notes/linux`, …).
  Open or create pages from a command palette (`ctrl+k`); `shift+enter` creates a page with the
  exact name you typed.
- **A real terminal** (press `` ` ``) with `ls`, `cd`, `cat`, `edit`, `mv`, `cp`, `rm`, `grep`,
  `history`, `diff`, `restore`, `set`, `login` and more. It has tab completion and history.
- **Editor** with line numbers, live markdown preview, indent/outdent, list continuation, drafts
  that survive a reload, and conflict detection when two tabs edit the same page.
- **Images**: paste or drop a screenshot into the editor and it uploads to R2 and drops in the
  markdown. If you paste an image anywhere else on the site, it uploads and copies the link.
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
| UI (HTML/JS/CSS) | **Workers Static Assets** | Served straight from the edge without running the Worker. |

**No access keys are needed.** The Worker reaches KV and R2 through bindings, which are
authenticated by Cloudflare itself. S3-style R2 access keys are only for external tools such as
rclone, and this project doesn't use them. The only secret is your own `ADMIN_TOKEN`.

### Caching layers

1. **Static UI**: Cloudflare's asset layer serves it with ETag revalidation.
2. **KV edge cache**: each location keeps a page it has read for `KV_CACHE_TTL` seconds
   (default 60, minimum 30).
3. **Browser revalidation**: pages and raw views send ETags, so a reload of an unchanged page
   is an empty `304`.
4. **Immutable URLs**: old revisions (`/page@3`, `/raw/page@3`) and images (`/i/…`) are cached
   for a year.
5. **Edge Cache API** for images and for the page list (30 s). This layer **needs a custom
   domain**; on `*.workers.dev` the Cache API does nothing (everything still works, just with
   fewer cache hits).

Propagation: the browser that saves a page sees the change immediately. Readers elsewhere in the
world see it within about 60 s, because KV is eventually consistent.

---

## What goes where

| Thing | Where it lives |
|---|---|
| Binding names (`KV`, `BUCKET`, `ASSETS`) | `wrangler.toml`: names only, no ids |
| KV namespace and R2 bucket | Created automatically on first deploy (Wrangler 4.45+ "automatic provisioning") |
| `ADMIN_TOKEN` | Dashboard: **Secret** |
| All other settings | Dashboard: **Variables** (optional) |

`wrangler.toml` sets `keep_vars = true`, so deploys **don't wipe** the variables you set in the
dashboard. Secrets are never touched by deploys.

---

## Setup

You need a Cloudflare account with **R2 enabled** (R2 → "Purchase R2" once; the free tier
covers 10 GB). For the custom domain, you also need a domain on Cloudflare.

### Step 1: Generate your admin token

Any long random string works. For example:

```bash
openssl rand -hex 32
```

Keep it in your password manager. You type it once in the browser (`login`) and use it with
curl or `ebin`.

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
| `ADMIN_TOKEN` | **Secret** | The token from step 1 (required; at least 12 characters, ideally 64) |
| `SITE_NAME` | Text | Shown top-left, e.g. `charlie` (default `edgebin`) |
| `DEFAULT_VISIBILITY` | Text | `public`, `unlisted` (default) or `private`, for new pastes |
| `MAX_UPLOAD_MB` | Text | Image size limit (default `25`) |
| `MAX_PAGE_KB` | Text | Page size limit (default `2048`) |
| `MAX_REVISIONS` | Text | Revisions kept per page (default `25`, `0` disables history) |
| `KV_CACHE_TTL` | Text | Seconds a location caches a page (default `60`, min `30`) |
| `HLJS_URL` | Text | Syntax highlighter URL. `off` disables it; see Hardening |

Click **Deploy** after adding them. Variables apply to new requests within seconds.

> Builds also have a separate **Build variables** section. Don't put the token there; it
> belongs under *Variables and Secrets*.

### Step 4: Add a custom domain (recommended)

**edgebin** → **Settings** → **Domains & Routes** → **+ Add** → **Custom domain**, for example
`paste.example.com`. Cloudflare creates the DNS record and certificate. This also turns on the
edge Cache API layer.

### Step 5: Check the bindings

**edgebin** → **Settings** → **Bindings** should list `KV` (KV namespace), `BUCKET` (R2 bucket),
`ASSETS` and `CF_VERSION_METADATA`. Then open your domain, press `` ` ``, type `login` and paste
your token. Press `e` to write the main page.

---

## Using it

### Keys

| Key | Action |
|---|---|
| `ctrl+k` / `/` | Command palette: pages, images, commands. `Tab` switches tabs; `shift+enter` creates a page |
| `` ` `` or `ctrl+`` ` | Terminal |
| `e` / `n` / `g` | Edit / new page / home |
| `r` / `y` / `h` / `w` | Raw / copy link / history / wrap long lines |
| editor `ctrl+s` | Save (`ctrl+enter` saves and closes, `esc` cancels) |
| editor `alt+p` / `alt+z` | Live preview / soft wrap |

Click a line number to link to it; shift+click selects a range (`#L3-L9`). `[[page]]` makes a
wiki link.

### Terminal

```
ls [-l] [prefix]        cd <page> | .. | ~       cat [page]        new [name]
edit [page]             w / wq / q / q!          rm <page> [-f]    mv [from] <to>   cp [from] <to>
history [page]          diff <rev> [rev2]        restore <rev>     grep <text>
set lang sh | set vis private | set exp 1d | set burn on | set title …
upload  images  rmimg <id.ext>   raw  url  dl  stat  curl  export  theme  login  logout  whoami  help
```

### curl

```bash
export EDGEBIN_TOKEN=...   # your ADMIN_TOKEN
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
| `GET /api/whoami` | Check whether your token is accepted |

All writes need `Authorization: Bearer <ADMIN_TOKEN>`.

---

## Free-tier budget

The Workers Free plan includes, per day: **100,000 KV reads, 1,000 KV writes, 1,000 deletes and
1,000 lists**, plus 1 GB of KV storage. A save costs 1 to 3 writes (the page, its previous
revision, and pruning the oldest), so a few hundred saves a day is comfortable. Reads are mostly
served from the edge cache. If you outgrow this, the $5/month Workers Paid plan removes the
daily caps.

## Hardening (optional)

- **Self-host the highlighter**: `npm run vendor:hljs`, commit `public/assets/vendor/`, and set
  `HLJS_URL=/assets/vendor/highlight.min.js`. Then the page loads no third-party scripts.
- **Rate-limit the API**: Security → WAF → Rate limiting rule on `/api/*` (for example 60
  requests/min per IP).
- The token lives in your browser's localStorage. Run `logout` on shared machines.
- Burn-after-read pages never put content in the HTML, so chat link previews (Slack, Discord)
  can't burn them by accident. Owners viewing their own burn page don't burn it either.

## Local development

```bash
cp .dev.vars.example .dev.vars      # local-only ADMIN_TOKEN, git-ignored
npx wrangler dev                    # http://localhost:8787 with local KV/R2 emulation
npm test                            # API tests against an in-memory mock runtime
npm run preview:mock                # UI preview without wrangler (mock storage)
```

## Layout

```
wrangler.toml          bindings by name only; no ids or secrets
src/index.js           router, HTML shell + boot data, caching, curl shortcuts, JSON API
src/store.js           pages and revisions on KV
src/images.js          uploads on R2 (sniffs the real file type) + edge-cached serving
src/util.js            config from env, auth (constant-time), slugs
public/shell.html      HTML shell (the Worker injects page data so first paint needs no extra request)
public/assets/app.js   UI: viewer, editor, palette, terminal
public/assets/md.js    small, safe markdown renderer (raw HTML is always escaped)
public/assets/app.css  styles (dark and light themes)
bin/ebin               CLI helper
test/                  mock runtime, smoke tests, local preview server
```
