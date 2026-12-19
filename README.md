# SyncPad — Real-Time Collaborative Editor

Several people edit the same document at the same time and see each other's
typing, cursors and selections live.

**Stack:** React (Vite) · Quill rich-text editor · Node.js · WebSockets (`ws`) · PostgreSQL

![Editor with live avatar cursors](docs/editor.png)

![Rich formatting](docs/formatting.png)

| Documents | Avatar picker | Sharing | Download |
|---|---|---|---|
| ![](docs/documents.png) | ![](docs/avatar.png) | ![](docs/share.png) | ![](docs/download.png) |

## Features

- **Full rich-text editing.** Choose from 12 fonts and sizes from 10 to 64. You can use bold, italic, underline, strikethrough, text colour and highlight, sub- and superscript, headings (H1–H4), left/centre/right/justified alignment, line spacing, bulleted, numbered and check lists, indent, quotes, code blocks, links, images (inserted, pasted or dragged in; resized automatically) and video embeds. There's also clear formatting, undo/redo, find & replace (Ctrl+F), print, a document outline built from your headings, word count and reading time, and a light or dark page.
- **Live updates over WebSockets.** Each keystroke becomes a small operation that is sent to the server and broadcast to everyone else.
- **Multiple users with visible cursors.** Each person gets a colour. Their caret, name tag and selection appear in everyone's editor.
- **Simultaneous edits.** Operational Transformation (OT) merges edits that happen at the same moment, so every copy ends up with the same text, including formatting. Two people can bold and type in the same sentence at once.
- **Reconnection.** If the Wi-Fi drops you can keep typing. On reconnect the client sends its last revision number. The server replays only the changes you missed, and then your unsent edits are rebased and sent. Retries back off: 1 s, 2 s, 4 s, up to 10 s.
- **Revision history.** Save named versions, get automatic versions every 150 edits, preview old versions and restore one. Before restoring, the current text is saved as "Before restore", so a restore can be undone.
- **Access permissions.** Each document has one Owner, plus Editors and Viewers. The owner can also give link access ("anyone with an account can view/edit"). The server enforces the roles: a viewer's edits are rejected. Role changes reach people who already have the document open right away.
- **Upload files from your device.** Click **Upload file** or drag a file anywhere onto the documents page. Supported formats are Word (.docx), PDF, .txt, .md, .html, .rtf, .csv, .json and .log, up to 20 MB. Word files keep their headings, bold, italic, underline, lists, links and images. The new document opens with the Share panel ready, so you can give people edit or view access right away.
- **Download in many formats.** Anyone with access, viewers included, can use **Download** to get a PDF, Word (.docx), Markdown, plain text, HTML or Rich Text (.rtf) copy of the latest version. PDF and Word downloads keep the fonts, sizes, colours, alignment, line spacing, lists, quotes, code blocks, links and images.
- **Avatars.** Pick one of 16 illustrated characters or upload your own photo. The browser crops it to a small square before upload. Your avatar marks your cursor in everyone's editor, and when you type your name slides out beside it with a typing indicator. Avatar changes appear for everyone right away.
- **Dark lavender UI.** Includes a split-screen login, a searchable document grid with live previews, a white page on a dark lavender workspace with a floating toolbar and outline sidebar, a presence stack with typing glow, and slide-in Share and Version history panels.
- **Accounts.** Passwords are hashed with scrypt. Requests use signed (HMAC) tokens.

## How the sync works (the interesting part)

```
 Browser A                    Server (single source of truth)              Browser B
 types "x"  ── op{rev:5} ──▶  transform against ops 5..now                 
                              apply → rev 6, save to PostgreSQL            
            ◀── ack ───────── broadcast ──────────── op{rev:6} ──────────▶  transform against
                                                                           its unsent edits, apply
```

- Documents and changes are **Quill Deltas**: lists of insert / retain / delete steps, each with formatting attributes such as `{bold: true}` or `{header: 1}`. Deltas support `compose` and `transform`, which is what operational transformation needs.
- `sync.js` is the client state machine and is shared with the tests. At most one change is in flight, and later typing is buffered and composed.
- The server keeps one `DocSession` per open document (`server/src/docSession.js`). It checks each change, gives it a revision number, transforms changes that arrive late (`history.transform(change, true)`), and writes changes and content to PostgreSQL in order.
- `server/test/sync.test.js` fuzz-tests the algorithm. It runs 400 simulated sessions with three clients that type, delete and apply bold, colours, fonts, headings, alignment and lists, with random network delays. It then confirms every copy ends up with identical content and formatting.
- Documents written before the rich-text upgrade are converted automatically the first time they're opened, with `#` lines becoming headings and `-` lines becoming lists.

## Run it on Windows (or Mac/Linux)

You need **Node.js 18+** and **PostgreSQL**.

### 1. Start PostgreSQL

Pick one:

- **Docker Desktop:** in the project folder, run `docker compose up -d`.
- **PostgreSQL installed directly:** open *SQL Shell (psql)* and run:
  ```sql
  CREATE USER syncpad WITH PASSWORD 'syncpad';
  CREATE DATABASE syncpad OWNER syncpad;
  ```
  On PostgreSQL 15+ the `pgcrypto` extension is created automatically. If you get a permission error, run `ALTER USER syncpad SUPERUSER;` once. Alternatively, connect to the `syncpad` database as `postgres` and run `CREATE EXTENSION pgcrypto;`.

### 2. Start the server

```bash
cd server
npm install
npm start          # tables are created automatically on first run
```

Optional environment variables: `DATABASE_URL`, `PORT` (default 4000) and `JWT_SECRET`. **Set `JWT_SECRET` to a long random string in production.**

### 3. Start the client

```bash
cd client
npm install
npm run dev
```

Open http://localhost:5173. To try collaboration:
1. Create an account, then create a document.
2. In a **private/incognito window**, create a second account.
3. In the first window, click **Share** and add the second username as an editor.
4. Copy the URL into the second window and type in both at once.

To test reconnection, stop the server (Ctrl+C) and keep typing. Then start it again: the status pill goes Offline → Reconnecting → Live, and everything merges.

### Run the tests

```bash
cd server
npm test
```

## Project structure

```
syncpad/
├─ docker-compose.yml        PostgreSQL for local dev
├─ server/
│  ├─ schema.sql             users (with avatar), documents, permissions, operations, revisions
│  ├─ src/index.js           REST API + WebSocket server + heartbeat
│  ├─ src/docSession.js      live document: ordering, OT, broadcast, persistence
│  ├─ src/rich.js            Delta helpers: validation, plain-text conversion, old-doc upgrade
│  ├─ src/sync.js            client sync state machine (shared with tests)
│  ├─ src/files.js           upload import (docx/pdf/html/rtf/txt) + export (pdf/docx/md/txt/html/rtf)
│  ├─ src/auth.js            password hashing, tokens
│  ├─ src/db.js              pg pool, migrations, role lookup
│  └─ test/sync.test.js      rich-text convergence fuzz test
└─ client/
   ├─ src/App.jsx            login, document list, editor page
   ├─ src/useCollab.js       WebSocket + sync + reconnect hook
   ├─ src/RichEditor.jsx     Quill editor: toolbar, page, find & replace, print
   ├─ src/editorSetup.js     fonts, sizes, line spacing, colours, image compression, HTML→Delta
   ├─ src/Panels.jsx         share panel, revision history panel
   ├─ src/ProfileModal.jsx   avatar picker + photo upload
   ├─ src/avatars.jsx        16 preset characters, photo resize, <Avatar/>
   ├─ src/icons.jsx          inline SVG icons
   └─ src/sync.js            copy of the shared sync client
```

## Ideas to extend it

- Tables and comments in the editor.
- Run several servers behind Redis pub/sub, with each document pinned to one server.
- Comments and @mentions.
- Scanned PDFs have no text to import; adding OCR (e.g. Tesseract) would cover them.
