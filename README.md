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
  - Drag across several lines (or press ctrl+a twice) to select them together; copy, cut,
    delete or type over the selection.
  - Select text and **right-click** for bold, italic, underline, strikethrough, code and
    highlight (or `ctrl+b`/`i`/`u`, `ctrl+shift+x`).
  - **Images show inline where you paste or drop them**, like a chat. They upload to R2 in the
    background.
  - Notes are stored as plain markdown, so `curl` and `/raw` still give readable text.
- **Code in any language.** Click the language name in the status bar (bottom left) to pick a
  language or **⟲ detect** it. The editor colours the code as
  you type. Pasting code into an empty page detects the language and switches to it. The
  rendered **preview** opens in a pop-up only when you click it (`alt+p`): markdown, HTML
  (sandboxed), SVG, CSV as a table, JSON pretty-printed.
- **Smooth caret and fonts.** The editors draw their own caret that glides and fades like VS Code.
  In the terminal, `caret` lists the styles (smooth line, terminal block, underline, plain line,
  browser's own) and `font` lists the fonts (Inconsolata, Source Code Pro, Ubuntu Mono, Roboto
  Mono, Open Sans; self-hosted in `public/assets/fonts/`). Type a number, then pick where to keep it: `1` *this browser*, `2` *your account* (saved on the server,
  follows you to every browser you log in on) or, for the admin only, `3` *everyone* (the site default). A guest has no
  choice to make: it is just their browser. Shortcuts: `caret block -l` (browser), `font inconsolata -u` (account),
  `theme oled -g` (everyone, admin), `caret reset`. What applies: this browser's choice, else your account's, else the site default. The font covers the whole site (header, status bar, terminal, menus), not just the editors.
  On phones and tablets the device's own caret is used (it has the drag handles).
- **Rich paste.** Copy part of a web page (Medium, docs, a blog), Google Docs, Notion or Word and
  paste it into a note: headings, bold / italic / underline / strikethrough, links, nested lists,
  checklists, quotes, code blocks (with their language), tables, images (largest size) and
  dividers come along, and page junk (buttons, hidden text) is left out. A single formatted phrase
  goes in at the caret. Code copied from an editor still becomes a code block. `ctrl+shift+v`
  pastes plain text.
  The spacing comes along too: an empty line between paragraphs (none inside lists or around
  headings), and footnote marks like Wikipedia's [9] stay small and raised (`^superscript^`).
- **Empty lines are kept.** An empty line you leave in a note survives saving and reloading
  (stored as an extra blank line in the markdown), and takes about one line of space.
- **Undo / redo** (`ctrl+z`, `ctrl+shift+z` or `ctrl+y`) in notes and code. It only undoes *your*
  edits: what someone else typed in the meantime stays. Quick typing is one step.
- **Links.** Bare `https://…` links become clickable as soon as they're pasted (or when you leave
  the line you typed one on). While editing, clicking a link offers *Open link* / *Copy link*;
  `ctrl+click` opens it straight away.
- **Page width.** Drag the left or right edge of the page (invisible; the pointer turns into ↔) to
  make the page wider or narrower; double-click an edge for the default (800px). Notes, to-do lists
  and code pages all share this one width. In the
  terminal: `width`, `width 1100`, `width full`, `width reset`. Remembered in this browser.
- **Word wrap** is on wherever code is shown: scripts, code blocks in notes, old versions. A wrapped line keeps one
  line number. `wrap` in the terminal turns it off or on in this browser.
- **Backgrounds.** `background` in the terminal puts a very faint drawing behind the page you are on: Pencil, Flowers,
  Home, Shopping, Travel, Gym, Mountains, Beagle, Claude Code or None. Only you see it, on all your devices. Until you choose, the page's
  title decides ("Goa trip" gets Travel, "tobuy" gets Shopping), only when it clearly fits and never by what is written in
  the page. To-do lists have the pencil otherwise, notes nothing, code pages never one. The OLED theme shows none.
  The words are in `public/assets/backgrounds/titles.js`.
- **Tables** have resizable columns: drag any column border (the grips are invisible); width moves
  between the two columns next to it, so a table never runs off the page. Double-click a border
  for automatic widths. Widths are remembered in this browser, per page, and shrink to fit a
  narrower page.
- **Named users.** Each person has their own token (`TOKEN_BUNNXR`, `TOKEN_SANJI`, …). The
  terminal prompt, status bar, presence chips, history and `ls -l` show who made each change.
- **One main page plus as many named pages as you want** (`/`, `/charlie`, `/notes/linux`, …).
  Open or create pages from a command palette (`ctrl+space` or `ctrl+k`); `shift+enter` creates a page with the
  name you typed, in the folder that is open there.
- **A real terminal** (press `` ` ``) with `ls`, `cd`, `cat`, `edit`, `mv`, `cp`, `rm`, `grep`,
  `history`, `diff`, `restore`, `set`, `detect`, `preview`, `who`, `login` and more. It has tab
  completion and history.
- **Installs as an app, with sticky notes.** In Edge or Chrome, use *Install bunnxr notes* (address bar, or menu → Apps). It then has its own window and Start-menu entry, plus a **To-do** jump-list shortcut (the page `/todo`). Run `pin` (or `pin todo`, or pick *pin* in the palette) to open a page as a small sticky-note window with no scrollbar and no header, live-edited; park it on the desktop. `pin -t` keeps it on top of other windows instead.
- **To-do lists** are a page type, next to *note* and the code languages: click the type in the status bar (bottom left) and pick **to-do list**, or run `todo` (it opens the page `todo`, creating it as a to-do list the first time). A new page with `todo` in its name starts as one too. A page of this type holds **tasks and nothing else**: Enter adds a task, no markdown shortcut turns a line into a heading or list, there is no block menu, a paste becomes one task per line, images are refused, and the server enforces it too (curl, the API, an editor save or Claude adding a heading all end up as tasks). Switching an existing note to this type turns its text into tasks (the old text stays in the page history). Older plain notes with `todo` in their name keep the task tools but are not limited to tasks.
  - *The day.* A ticked task stays on the page for the rest of the day, so you can keep ticking. When the day turns over
    (3:00 AM India time unless you change it: `todo tz Europe/London`, `todo hour 4`, `todo time`), every ticked task leaves
    the page and goes to that page's **task history**: the circular-arrow-with-a-tick button next to *new page* in the header
    (to-do pages only). It lists tasks by the day they were finished, with the time, and each row has **undo** to put it back on
    the page. A renamed (`mv`) to-do page keeps its history.
  - *Adding.* The **add a task** line at the top (`enter`; start with `!! ` for important). New tasks go to the top of the list, below any important ones; or `ctrl+alt+n` / the `capture` command
    from any page, or the installed app's *Quick capture* shortcut: one line, straight onto the top of `todo`.
  - *Delete.* Highlight the task (arrow keys) and press **Delete**; `ctrl+z` brings it back. Or empty its text and it goes a few seconds later. A main task takes its sub-tasks with it.
  - *Important.* `alt+shift+f` on a task: it jumps to the top with a red bar (again to clear). Stored as `!! ` before the text; start a new task with `!! ` to add it flagged. There is no flag button for now.
  - *Moving.* Grab a task itself: press and drag with a mouse, or press and hold a moment with a finger, then drag (a plain click
    still edits; a quick swipe still scrolls). The tasks you pass slide out of the way. `alt+up` / `alt+down` move the task you are
    typing in. A task moves together with the sub-tasks under it. Phones buzz when a drag starts and on each swap. On a trackpad: hold `alt` and slide two fingers up or down over a task, let go of `alt` to drop it (without `alt`, two fingers scroll the page).
  - *Keyboard.* With no cursor in a task, **up / down** highlight the previous / next task instead of scrolling the page (from the first task, up goes to *Add a task*; in *Add a task*, down goes to the first task). On the highlighted task: **right** or **enter** puts the cursor at the end of it, **left** at the start, **space** ticks it, **delete** deletes it, **tab** / **shift+tab** make a sub-task, **alt+up / alt+down** move it, **alt+shift+f** flags it, **home / end** jump to the first / last, **esc** lets go. **Esc** inside a task comes back to the highlight, so you can go round without the mouse. A small hint of these keys shows while a task is highlighted. In the history window, up / down choose a task and enter (or u) puts it back.
  - *Sub-tasks* (one level only). **Slide a task right** (a finger anywhere on it, or drag sideways with the mouse on a task you are not typing in) and it becomes a sub-task of the task above; **slide it left** and it is a main task again. A short nudge does nothing. On a trackpad, slide **two fingers** sideways over the task. On a keyboard: `Tab` on a task with text opens a new empty sub-task under it; `Tab` on an empty task nests it under the task above; `Shift+Tab` makes a sub-task a main task. A sub-task cannot have sub-tasks; deeper ones already on a page are flattened when it opens. There are no buttons on a task row: it is keys, drag and slide.
  - *Empty tasks go.* Delete all the text of a task, or leave a new one empty and click away, and about 3 seconds later it is removed (typing again keeps it). Holding backspace only empties the task you are in; it does not run on into the one above. Only checklist tasks on to-do pages; other notes behave as before.
  - Code: `src/todo.js` (the clock), `public/assets/js/tasks.js` (history), `todo-tools.js` (flag, moving), `flip.js` (glide animation).
- **Works offline, and installs as an app.** A service worker (`public/assets/sw.js`, served at `/sw.js`) keeps the app's files and each page you
  open: the installed app starts instantly and opens without a connection (live edits queue and sync later). Private pages you opened
  while logged in are also kept on this device for that (wiped when you log out; public pages were already cached). The icon has a
  maskable version, so Windows / Android don't crop it. The install file is made per page (`/manifest.webmanifest?p=<page>`, `src/index.js`): *Add to Home Screen* on `/todo` opens `/todo`, named "todo", not the front page. Launching an installed app again (a taskbar click, a Windows hotkey on its shortcut) focuses its open window instead of opening a second one (`launch_handler` in the manifest). Each page installs as its own app, so `/todo` can sit on the taskbar next to the main one (in Edge: open `/todo` → menu → Apps → Install this site as an app, then pin it). On `localhost` the service worker does nothing, so edits show at once while developing.
- **Just start typing.** With nothing focused (say, right after the app's window comes to the front), typing or pasting goes straight into the page when you are logged in: on a to-do page into the *Add a task* line (a pasted block of lines becomes one task); on another note at its end (a paste gets the note's normal paste handling). There are no bare-letter shortcuts, so every letter is writing; only the backtick (terminal, along with caps lock twice) is taken. Raw, copy link, history, wrap and the rest are in the palette (`ctrl+k`) and the terminal; `ctrl+n` starts a new page.
- **Help window.** `help` in the terminal opens a window listing every keyboard shortcut, grouped, and every terminal command, with a filter box. The shortcuts come from a list in `registry.js`: when you add a key, register it next to its code with `shortcut('Group', 'ctrl+x', 'what it does')` and it appears there. Commands appear on their own. `help -t` prints the short list in the terminal instead.
- **Folders.** A page named `notes/linux` lives in the folder `notes`; folders exist as soon as a page is in them, and `mkdir` makes empty ones. In the terminal: `mkdir [path]`, `rmdir <folder>` (empty only), `cd <folder>` (`cd ..`, `cd -`, `cd` alone = the top, `cd <page>` opens it), `ls [-l] [-a] [folder]` (a small header shows where you are; folders first; `-a` lists every page flat), `mv <folder> <new>` (moves every page inside) and `rm -r <folder>`. Once you are in a folder, page names read from it (`new idea` makes `notes/idea`, `cat linux`, `mv a b`); `/name` is always from the top, and the prompt shows `~/notes/`. **The palette (`ctrl+space`) shows your pages one folder at a time**, not as a recent list: click a folder or press → to step into it, ← or backspace (or the top row) to go back out, enter opens a page. It starts in your own folder and reopens where you were until you refresh the site. Typing searches every page and folder, wherever you are.
- **Custom links** (page settings → *custom link*). A page can have a short address like `bunnxr.com/xyz`. bunnxr.com is answered by the portfolio Worker, which passes any path that is not one of its own files to the **shortener** Worker; the shortener looks the name up in its KV and redirects, so a custom link is just a record in the shortener that points at the page. Edgebin makes that record through the `SHORTENER` service binding (`wrangler.toml`), so a normal link needs nothing from the shortener. Changing the name moves the link, choosing *none* removes it, a taken name is refused, moving a page points its link at the new address, a copy does not get the original's link, and deleting the page deletes its link. The page keeps its link in its metadata (`meta.k`, `"shortener:xyz"`), which only the server sets. **The whole connection is `src/links.js`**: edit it (or have Claude edit it) to change how links are made, or add another Worker as a *link service* in its `PROVIDERS` list and it appears in every page's settings. Dashboard variables, if your hostnames differ: `LINK_HOST` (default bunnxr.com) and `LINK_ADMIN_HOST` (default links.bunnxr.com). **Raw links** (`url -raw` in the terminal, or the *serves the raw file* choice in settings): the terminal asks where to serve it (`bunnxr.com/xyz`), and the shortener then fetches the page's `/raw/<page>` and returns the text itself from that address, with no redirect, so `curl bunnxr.com/xyz | sh` works. The page's raw text becomes public to read (current version only; never burn-after-read pages) while editing, the app view, the API and old revisions stay private. This mode needs the shortener's `proxy` records (`serveRaw` in `shortener/src/index.js`), so deploy the shortener first. Tests: `node test/links.mjs` (with a stand-in shortener).
- **Find in this page** (`ctrl+f`, or the `search` command): highlights every match, `enter` / `shift+enter` step through. `grep` searches all pages.
- **Live-edit flashes.** A line someone else (or the to-do sweep, or an API call) just changed flashes in their colour with their name.
- **Export.** In the terminal: `export` saves the page you are on as a file with its own extension (a note as `.md`, a Python page as `.py`). `export <page>` does another page. `export -md`, `-txt`, `-html`, `-json` and `-pdf` convert it (a code page becomes a markdown code block with `-md`); `export -py`, `-sh`… (any extension) save the text under that name. `-pdf` writes a real PDF (A4 pages, standard fonts, headings and tasks laid out); if the page has characters those fonts lack (Hindi, Japanese…) it opens the browser's print window instead, where you choose *Save as PDF*. `export -a` puts **every page** in one .zip of `.md` files; `export -a -json` is the single JSON backup. `dl` still downloads the page as `.md` (`dl -n` keeps its own extension).
- **Pastebin features**: random short ids, syntax highlighting for about 30 languages, raw view,
  download, line links (`#L3-L5`), expiry (10m to 30d), burn after read, and three visibilities:
  *public* (anyone, no login), *common* (any logged-in user; the default) and *private* (only you), up to 1000 versions per page (only the changed lines are stored) with diff and restore, full-text grep and a JSON export.
- **curl-native**: `curl https://paste.you/page` returns plain text, and you can `POST` or `PUT`
  to create pages. `bin/ebin` wraps this into a small CLI.

---

## Why this stack (where things are stored)

| Data | Where | Why |
|---|---|---|
| Pages, revisions, live editing | **Durable Objects**: one *room* per page (SQLite-backed, Free plan) | The room is the page's home. It stores the text and history, and everyone editing the page connects to it, so edits are ordered and broadcast instantly. The Free plan allows ~100,000 storage writes a day, so every change can be saved within a second. |
| Page list + search text | **Durable Object**: one *directory* | Rooms can't be listed, so each room tells the directory about its page (at most every 10 s while typing). `ls`, ctrl+k, `grep` and `export` read from it. |
| Images | **R2** | No egress fees. In front of it, the Worker caches every image at the edge as immutable (`max-age=1y`), so repeat views never reach R2. |
| UI (HTML/JS/CSS) | **Workers Static Assets** | Served straight from the edge without running the Worker. |

There is **no Workers KV** any more (its Free plan allows only 1,000 writes a day). Older installs
keep the `KV` binding just long enough to move their pages over; see *Upgrading from KV* below.

**No access keys are needed.** The Worker reaches R2 and the Durable Objects through bindings,
which Cloudflare authenticates itself. The only secrets are your users' tokens.

### How live editing works

- Each open page keeps a WebSocket to `/api/live/<page>`, handled by that page's room.
- **Notes** sync per block: a paragraph, checklist item or image is one unit, and the last writer
  wins on a block. The presence tags make clashes rare.
- **Code** syncs character ranges with operational transform. Two people typing in the same file
  at once both keep their keystrokes.
- If the connection drops, you keep typing. Edits are sent when it reconnects, and a heartbeat
  replaces connections that died silently.
- Changes are saved about a second after you stop typing. All typing goes into one
  revision until the page has been left alone for 10 minutes (or for an hour at most). Typing
  that is erased again leaves no revision. `ctrl+s` finishes the revision at once.
- Reads (the app, `/raw`, curl, the API) come from the room too, so they always show the latest
  text.
- Rooms use the WebSocket Hibernation API: an idle room leaves memory (no duration billing) while
  connections stay open.

**Distance:** a room runs in one Cloudflare location, near whoever opened the page first. Someone
far away sees your edits roughly 100 ms after you type, and a first, uncached page load costs them
a round trip to that location. Their own typing is always instant.

### Caching layers

1. **Your browser**: every page you've opened is kept in local storage, so going back to it
   renders instantly; the room then sends the live version. Private pages are never cached.
2. **Static UI**: the app is packed into three files whose URLs carry a hash of their content
   (`?v=…`), and `public/_headers` marks `/assets/*` immutable. Browsers keep them for a year, and a
   deploy only makes them download the files that changed.
3. **Browser revalidation**: pages and raw views send ETags, so a reload of an unchanged page is an
   empty `304`.
4. **Immutable URLs**: images (`/i/…`) are cached for a year. Older versions (`/page@3`) need a
   login and are never cached.
5. **Edge Cache API** for images. This layer **needs a custom domain**; on `*.workers.dev` the
   Cache API does nothing (everything still works, just with fewer cache hits).

---

## What goes where

| Thing | Where it lives |
|---|---|
| Binding names (`ROOMS`, `DIR`, `BUCKET`, `ASSETS`) | `wrangler.toml`: names only, no ids |
| R2 bucket | Created automatically on first deploy (Wrangler 4.45+ "automatic provisioning") |
| `ROOMS` and `DIR` Durable Objects | Created on deploy from the `[[migrations]]` entries in `wrangler.toml` |
| `TOKEN_BUNNXR`, `TOKEN_SANJI` (one per person) | Dashboard: **Secrets** |
| All other settings | Dashboard: **Variables** (optional) |

`wrangler.toml` sets `keep_vars = true`, so deploys **don't wipe** the variables you set in the
dashboard. Secrets are never touched by deploys.

### Upgrading from KV (existing installs)

1. Deploy this version **with the `KV` binding still in `wrangler.toml`** (it is, by default).
   Any page you open is moved into its room automatically, with its history.
2. Log in, open the terminal and run `migrate`. It moves every remaining page and fills the page
   list and search. Wait for "done".
3. Delete the two `[[kv_namespaces]]` lines from `wrangler.toml` and deploy again. The old KV
   namespace stays in your account untouched; delete it in the dashboard when you're happy.

---

## Setup

You need a Cloudflare account with **R2 enabled** (R2 → "Purchase R2" once; the free tier
covers 10 GB). For the custom domain, you also need a domain on Cloudflare.

### Step 1: Generate a token for each person

One per user. Any long random string works; run this once for bunnxr and once for sanji:

```bash
openssl rand -hex 32
```

Do not make one up yourself: the token is the whole login, and a random one this long cannot be
guessed. To replace a token, change its secret in the dashboard and `login` again everywhere it is
used (browsers, `ebin`, the MCP connector).

Each person keeps their own in a password manager, types it once in the browser (`login`), and
uses it with curl or `ebin`. The part after `TOKEN_` in the secret's name is the name they show
up as.

### Step 2: Deploy (pick one)

**A) Dashboard only, from GitHub (no local tools)**

1. Push this folder to a GitHub repo (it can be private).
2. Dashboard → **Workers & Pages** → **Create** → **Import a repository** → choose the repo.
3. Keep the defaults (deploy command `npx wrangler deploy`) → **Save and Deploy**.
   The first build creates the R2 bucket and the Durable Objects for you. Every later `git push` redeploys.
   If a build ever complains about provisioning, run option B once from your machine; after
   that the resources stay linked.

**B) From your terminal**

```bash
npm install
npx wrangler login
npx wrangler deploy        # creates the R2 bucket + Durable Objects on first run
```

Wrangler may write the new resource ids back into your local `wrangler.toml`. They're
identifiers, not credentials, but you can delete those lines; the resources stay linked to the
Worker either way.

### Step 3: Add the secret and variables in the dashboard

Dashboard → **Workers & Pages** → **edgebin** → **Settings** → **Variables and Secrets** → **+ Add**

| Name | Type | Value |
|---|---|---|
| `TOKEN_BUNNXR` | **Secret** | bunnxr's token from step 1 (64 characters; under 8 is refused; quotes and spaces around it are ignored) |
| `TOKEN_SANJI` | **Secret** | sanji's token. Add `TOKEN_<NAME>` for anyone else later |
| `SITE_NAME` | Text | Shown top-left and as the tab title on the main page (default `bunnxr`) |
| `GUEST_UPLOAD_MB` | Text | Image size limit for guests pasting on the main page (default `12`, `0` turns guest uploads off) |
| `DEFAULT_VISIBILITY` | Text | `public`, `common` (default) or `private`, for new pages |
| `MAX_UPLOAD_MB` | Text | Image size limit (default `25`) |
| `MAX_PAGE_KB` | Text | Page size limit (default `1024`, max `1536`) |
| `MAX_FILE_KB` | Text | Size limit for one file Claude sends with `upload_file` (default `512`, never more than `MAX_PAGE_KB`) |
| `MAX_REVISIONS` | Text | Revisions kept per page (default `1000`, `0` disables history). Old ones are stored as just the changed lines. Set in `wrangler.toml` under `[vars]`: change it there, a deploy overwrites the dashboard value |
| `HLJS_URL` | Text | `off` turns code colours off. Anything else is ignored: the highlighter is part of the app |
| `ADMIN_TOKEN` | Secret | Optional, older setup: still logs in, as `root` (or `ADMIN_NAME`) |

Click **Deploy** after adding them. Variables apply to new requests within seconds.

> Builds also have a separate **Build variables** section. Don't put the token there; it
> belongs under *Variables and Secrets*.

### Step 4: Add a custom domain (recommended)

**edgebin** → **Settings** → **Domains & Routes** → **+ Add** → **Custom domain**, for example
`paste.example.com`. Cloudflare creates the DNS record and certificate. This also turns on the
edge Cache API layer.

### Step 5: Check the bindings

**edgebin** → **Settings** → **Bindings** should list `ROOMS` and `DIR` (Durable Objects), `BUCKET` (R2 bucket), `ASSETS` and `CF_VERSION_METADATA`. Then open your domain and start
typing on the main page. To edit other pages, press `` ` ``, type `login` and paste your token;
the prompt changes to `bunnxr@bunnxr:~#` (or `sanji@…`).

---

## Using it

### Keys

| Key | Action |
|---|---|
| `ctrl+space` / `ctrl+k` | Command palette (Control+Space on a Mac too): pages, images, commands. `Tab` switches tabs; `shift+enter` creates a page |
| `` ` ``, `ctrl+`` ` or `caps lock` twice | Terminal (`esc` closes it) |
| `ctrl+n` / `cmd+n` | New page (the installed app gets the key; a browser tab may keep it for a new window: use `ctrl+k` there) |
| `ctrl+f` | Find in this page |
| `ctrl+alt+n` | Quick capture: add a line to the `todo` page from anywhere |
| `alt+up` / `alt+down` / `alt+shift+f` | On a to-do page: move the task you are in / flag it important |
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
detect  preview  who  upload  images  rmimg <id.ext>  raw  url  dl  stat  curl  export  theme  background
login  logout  whoami  who  migrate  help
```

### curl

```bash
export EDGEBIN_TOKEN=...   # your own token (TOKEN_<NAME>)
curl https://paste.example.com/notes/linux                           # plain text for curl/wget
curl -H "Authorization: Bearer $EDGEBIN_TOKEN" --data-binary @log.txt "https://paste.example.com/?exp=1d"
curl -H "Authorization: Bearer $EDGEBIN_TOKEN" -T nginx.conf "https://paste.example.com/configs/nginx?lang=nginx&vis=private"
curl -H "Authorization: Bearer $EDGEBIN_TOKEN" --data-binary @shot.png https://paste.example.com/api/upload
```

Query options: `lang`, `vis` (`public|common|private`), `exp` (`10m`, `1h`, `1d`, `1w`, `never`),
`burn=1`, `title`.

### `bin/ebin` (kept on the owner's computer, not in the repo)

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
| `GET /api/history/<page>` | List revisions (needs a login, like `/page@3` and `/raw/page@3`) |
| `POST /api/move`, `POST /api/copy` | Body `{from, to}` |
| `GET /api/grep?q=` | Full-text search |
| `POST /api/upload?name=` | Upload an image (raw body) |
| `GET /api/images` | List images |
| `DELETE /api/images/<id.ext>` | Delete an image |
| `GET /api/export` | Download everything as JSON |
| `GET /api/whoami` | Which user your token belongs to (`{authed, user}`) |
| `GET /api/live/<page>` | WebSocket for live editing; first message `{t:"hello", token}` |
| `GET` / `PUT /api/settings` | Site-wide caret and font (`{caret, font}`); anyone reads, logged-in users change |
| `POST /api/migrate[?cursor=]` | One-time move of old KV pages into rooms (the `migrate` command loops this) |

All writes need `Authorization: Bearer <your token>`. The one exception: guests can upload
images (up to `GUEST_UPLOAD_MB`) for the open main page, and edit the main page live.

---

## Free-tier budget

Durable Objects on the Workers Free plan include, per day: **100,000 requests** (20 WebSocket
messages count as one), **13,000 GB-s of duration**, about **100,000 storage writes** and 5 GB of
storage in total.

- Typing saves the page about once a second (1–2 writes), plus a page-list update at most every
  10 s. That's roughly 7,000 writes per hour of non-stop typing, so ~14 hours a day fits.
- Opening or reading a page is one request; just viewing writes nothing.
- Hibernation keeps idle rooms from counting against duration, even with tabs left open.

If you outgrow this, the $5/month Workers Paid plan removes the daily caps.

## Login protection

Built in, nothing to set up:

- **10 different wrong tokens within 15 minutes lock that network address out for 15 minutes.** Every
  further lock lasts twice as long, up to a day. A quiet day clears it.
- The count covers every way in: the browser, the API, curl, `/mcp` and the live connection.
- While an address is locked even the right token gets the same `429` answer, so a guess never shows it
  was right. Public pages stay readable, and other addresses are not affected.
- An old token that a device keeps sending counts once, so it cannot lock you out.
- Locks are written to the Worker's log (`npx wrangler tail`).

Locked yourself out? Wait, or use another network (a phone on mobile data).

## Hardening (optional)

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
npm install                         # wrangler, plus esbuild and highlight.js for the build
cp .dev.vars.example .dev.vars      # local-only user tokens, git-ignored
npx wrangler dev                    # http://localhost:8787 with local R2 + Durable Objects
npm test                            # OT fuzz + note round-trips, then API tests on a mock runtime
npm run test:live                   # real WebSocket tests against a running `wrangler dev`
npm run perf                        # how fast pages open and typing feels, on a pretend slow phone
```

The last three need the `test/` folder, which is not in the repo.

`wrangler dev` and `wrangler deploy` first run `build.mjs`, which packs the browser code into
`public/assets/dist/`. That folder and `src/built.js` are made by the build: don't edit or commit
them. If Cloudflare builds from the repository, it must install the dev dependencies (it does by
default).

## Where things are (one file per job)

To change something, open only the file for that job.

**Worker (`src/`)**

```
index.js        entry point + routing: which URL goes where
pages.js        serving a page: the HTML app (title, boot data, CSP, preloads) and /raw text
api.js          the JSON API (/api/*): pages, history, move/copy, grep, upload, export, migrate
files.js        one-time links that send a whole file to or from a page (MCP upload_file / download_file)
cli.js          curl shortcuts (POST / and PUT /<page>), request-body parsing, random ids
room.js         a page's room: stores the page + revisions, saves, read/write/delete/move actions
room-live.js    a page's room, live part: WebSocket messages, presence, OT, note blocks
directory.js    the page list + search text (ls, ctrl+k, grep, export)
store.js        page/revision rules: revisions, coalescing, expiry, visibility, burn, size limit
guard.js        counts wrong logins per network address and locks it out
dokv.js         adapter so store.js runs on a room's own storage
rooms.js        helpers to call rooms and the directory
migrate.js      one-time move of old pages off Workers KV
settings.js     site-wide caret/font settings: allowed values
images.js       image uploads on R2 (checks the real file type) + edge-cached serving
assets.js       the links to the packed browser files
built.js        their content hashes (made by build.mjs)
util.js         settings from env vars, user tokens (constant-time), slugs, responses
```

**Browser (`public/`)**

```
shell.html            the HTML shell the Worker fills in
_headers              immutable caching for /assets/*
assets/app.css        all styles (dark and light themes)
assets/md.js          small, safe markdown renderer (raw HTML is always escaped)
assets/doc.js         shared with the Worker: note blocks <-> markdown, OT for code
assets/js/main.js     entry point: loads everything, boots the page
assets/js/core.js     shared state, DOM helper, formatting, api() client, toasts, local page cache
assets/js/layout.js   header, brand/title, status bar element, file picker
assets/js/nav.js      moving between pages, loading a page, back/forward
assets/js/live.js     the live connection: presence, sync, offline replay
assets/js/render.js   drawing a page: page head, language picker, presence chips, read-only views
assets/js/note.js     the note editor: checklists, lists, images, keys, paste, right-click menus
assets/js/note-select.js selecting across several note lines (drag, ctrl+a twice)
assets/js/undo.js        undo / redo history for notes and code (only your own edits)
assets/js/tables.js      resizable table columns, widths saved in this browser
assets/js/html-paste.js  rich paste: copied HTML (web pages, Docs, Notion) -> note blocks
assets/js/wraprows.js    word wrap in the code editor: how many rows each line takes
assets/js/pagewidth.js   page width: drag the page edges, `width` command
assets/js/code.js     the code editor: typing, line numbers, peer markers
assets/js/codeview.js the coloured text behind the code editor, fast for very long scripts
assets/js/hl-entry.js highlight.js with our languages, for the page and the background worker
assets/dist/          the packed files browsers really load (made by build.mjs)
assets/js/caret.js    caret/selection helpers, note text <-> markdown, bold/italic/underline/strike
assets/js/place.js    continue where you left off: scroll and last edit of each page, kept on this device
assets/js/hl-extra.js richer code colours: colours what highlight.js leaves plain (shell commands, flags, variables; calls, operators, brackets)
assets/js/lang.js     languages: highlight.js loading, colouring in the background, the language list, language detection
assets/js/popups.js   preview pop-up, page settings, right-click menu, startEdit
assets/js/images.js   uploading images (into notes, as links in code, or to the clipboard)
assets/js/status.js   the status bar contents
assets/js/palette.js  the ctrl+k palette
assets/js/terminal.js the terminal itself (input, history, completion)
assets/js/registry.js the command registry (cmd())
assets/js/cmd-pages.js terminal commands for pages (ls, cd, cat, history, diff, grep, …)
assets/js/cmd-misc.js  other terminal commands (login, whoami, set, stat, export, migrate, …)
assets/js/keys.js     global keyboard shortcuts, paste/drop anywhere, leave warning
assets/js/tasks.js    a to-do page's task history pop-up (undo, grouped by day)
assets/js/history.js  the versions window and the red/green view of one version (/page@7)
assets/diff.js        line diff and patches, shared with the Worker (old versions are stored as patches)
assets/backgrounds/    page backgrounds: one folder each, list.js (how to add one is at its top), titles.js (which title gets which)
assets/js/background.js which background a page shows; cmd-background.js is the `background` command
assets/js/todo-tools.js to-do pages: important flag, drag / keyboard moving, sub-tasks
assets/js/flip.js     the glide animation when lines move
assets/js/findbar.js  find in this page (ctrl+f)
assets/js/capture.js  quick capture (ctrl+alt+n, /?capture)
assets/js/zip.js      the tiny .zip writer behind `export -a`
assets/js/export.js   the `export` command (one page in any format, or all pages)
assets/js/pdf.js      the small PDF writer behind `export -pdf`
assets/sw.js          the service worker (offline + instant start), served at /sw.js by src/index.js
src/links.js          custom links for pages (bunnxr.com/xyz) through the shortener Worker
src/todo.js           to-do pages: the day's cutoff in any time zone, which ticked tasks are due
assets/js/smoothcaret.js the animated caret (smooth / block / underline / line / browser)
assets/js/folders.js  Folder paths, building the page tree (the palette and `ls` read it)
assets/js/cmd-folders.js  mkdir, rmdir, cd, ls, folder mv / rm -r
assets/js/prefs.js    caret / font / theme settings (THEMES list), this browser / your account / everyone (admin)
assets/fonts/         self-hosted site fonts + fonts.css
```

**Other:** `build.mjs` (packs the browser code), `wrangler.toml` (bindings by name only; no ids or secrets). Not in the repo: `bin/ebin` (CLI helper), `test/` (OT fuzz, mock
runtime + smoke tests, live WebSocket tests, `perf.mjs` for speed).
