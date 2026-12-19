import http from 'node:http';
import express from 'express';
import { WebSocketServer } from 'ws';
import { q, migrate, roleFor } from './db.js';
import { hashPassword, checkPassword, signToken, verifyToken, requireAuth, pickColor } from './auth.js';
import { getSession, peekSession, updateUserEverywhere } from './docSession.js';
import { convertFile, exportDoc, UserError, MAX_UPLOAD, EXPORT_FORMATS } from './files.js';
import { Delta, checkOps, isDocument, deltaToText, asDocument, MAX_DOC_LENGTH } from './rich.js';

const PORT = process.env.PORT || 4000;
const app = express();
app.use(express.json({ limit: '25mb' })); // documents may contain images
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.CLIENT_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-File-Name');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  if (e instanceof UserError) return res.status(400).json({ error: e.message });
  console.error(e);
  res.status(500).json({ error: 'Server error' });
});

const userJson = (u) => ({ id: u.id, username: u.username, color: u.color, avatar: u.avatar || null });

// Avatar: a preset ("preset:0".."preset:15") or an uploaded photo the browser
// already shrank to a small square image (data URL, max ~300 KB).
function validAvatar(a) {
  if (a === null) return true;
  if (typeof a !== 'string') return false;
  if (/^preset:\d{1,2}$/.test(a)) return true;
  return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(a) && a.length < 300_000;
}

// ---------- Auth ----------
app.post('/api/auth/register', wrap(async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!/^[a-z0-9_]{3,20}$/.test(username)) return res.status(400).json({ error: 'Username: 3-20 letters, numbers or _' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  const exists = await q('SELECT 1 FROM users WHERE username = $1', [username]);
  if (exists.rows.length) return res.status(409).json({ error: 'That username is taken' });
  const { rows } = await q(
    'INSERT INTO users (username, password, color) VALUES ($1,$2,$3) RETURNING id, username, color',
    [username, hashPassword(password), pickColor(username)]
  );
  res.json({ token: signToken(rows[0]), user: userJson(rows[0]) });
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const { rows } = await q('SELECT * FROM users WHERE username = $1', [username]);
  if (!rows.length || !checkPassword(String(req.body.password || ''), rows[0].password)) {
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  res.json({ token: signToken(rows[0]), user: userJson(rows[0]) });
}));

// ---------- Profile ----------
app.get('/api/me', requireAuth, wrap(async (req, res) => {
  const { rows } = await q('SELECT id, username, color, avatar FROM users WHERE id = $1', [req.user.id]);
  if (!rows.length) return res.status(401).json({ error: 'Please log in' });
  res.json(userJson(rows[0]));
}));

app.patch('/api/me', requireAuth, wrap(async (req, res) => {
  const { avatar } = req.body;
  if (!validAvatar(avatar)) return res.status(400).json({ error: 'That image could not be used. Try a JPG or PNG.' });
  const { rows } = await q('UPDATE users SET avatar = $2 WHERE id = $1 RETURNING id, username, color, avatar', [req.user.id, avatar]);
  await updateUserEverywhere(req.user.id, { avatar });
  res.json(userJson(rows[0]));
}));

// ---------- Documents ----------
app.get('/api/docs', requireAuth, wrap(async (req, res) => {
  const { rows } = await q(
    `SELECT d.id, d.title, d.updated_at, u.username AS owner, u.color AS owner_color, u.avatar AS owner_avatar,
            length(d.content) AS size, left(d.content, 160) AS preview,
            CASE WHEN d.owner_id = $1 THEN 'owner' ELSE p.role END AS role
       FROM documents d
       JOIN users u ON u.id = d.owner_id
       LEFT JOIN permissions p ON p.doc_id = d.id AND p.user_id = $1
      WHERE d.owner_id = $1 OR p.user_id = $1
      ORDER BY d.updated_at DESC`,
    [req.user.id]
  );
  res.json(rows);
}));

// Create a document: empty, or with starting content (e.g. an uploaded file
// that the browser already converted to rich text).
app.post('/api/docs', requireAuth, wrap(async (req, res) => {
  const title = String(req.body.title || 'Untitled').slice(0, 120);
  let doc = new Delta().insert('\n');
  if (req.body.delta) {
    try { doc = checkOps(req.body.delta.ops); } catch { throw new UserError('That content could not be used.'); }
    if (!isDocument(doc)) doc = doc.insert('\n');
    if (doc.length() > MAX_DOC_LENGTH) throw new UserError('That document is too large.');
  }
  const text = deltaToText(doc);
  const { rows } = await q(
    'INSERT INTO documents (title, owner_id, content, delta) VALUES ($1,$2,$3,$4) RETURNING id, title',
    [title, req.user.id, text, JSON.stringify(doc)]
  );
  if (req.body.label) {
    await q(
      'INSERT INTO revisions (doc_id, revision, content, delta, label, user_id) VALUES ($1,0,$2,$3,$4,$5)',
      [rows[0].id, text, JSON.stringify(doc), String(req.body.label).slice(0, 80), req.user.id]
    );
  }
  res.json(rows[0]);
}));

async function loadDocFor(req, res, minRole) {
  const role = await roleFor(req.params.id, req.user.id).catch(() => null);
  const rank = { viewer: 1, editor: 2, owner: 3 };
  if (!role) { res.status(404).json({ error: 'Document not found or no access' }); return null; }
  if (rank[role] < rank[minRole]) { res.status(403).json({ error: `Needs ${minRole} access` }); return null; }
  return role;
}

// ---------- Upload: turn a file into HTML the editor can load ----------
app.post(
  '/api/convert',
  requireAuth,
  express.raw({ type: () => true, limit: MAX_UPLOAD }),
  wrap(async (req, res) => {
    const name = decodeURIComponent(String(req.headers['x-file-name'] || 'document.txt')).slice(0, 200);
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'The file is empty.' });
    try { res.json(await convertFile(req.body, name)); }
    catch (e) {
      if (e instanceof UserError) throw e;
      console.error('[convert]', e.message);
      throw new UserError('Could not read that file. Is it damaged or password-protected?');
    }
  })
);

// ---------- Download in another format ----------
app.get('/api/docs/:id/export', requireAuth, wrap(async (req, res) => {
  if (!(await loadDocFor(req, res, 'viewer'))) return;
  const format = String(req.query.format || 'pdf');
  if (!EXPORT_FORMATS[format]) return res.status(400).json({ error: 'Unknown format' });
  const { rows } = await q('SELECT title, content, delta FROM documents WHERE id = $1', [req.params.id]);
  let doc = asDocument(rows[0].delta, rows[0].content);
  const live = peekSession(req.params.id);
  if (live) doc = (await live).doc; // newest content, even if not yet written to disk
  const { body, mime, ext } = await exportDoc(rows[0].title || 'Untitled', doc, format);
  const base = (rows[0].title || 'document').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 100) || 'document';
  const ascii = base.replace(/[^\x20-\x7e]/g, '_');
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Disposition', `attachment; filename="${ascii}.${ext}"; filename*=UTF-8''${encodeURIComponent(base)}.${ext}`);
  res.send(body);
}));

app.get('/api/docs/:id', requireAuth, wrap(async (req, res) => {
  const role = await loadDocFor(req, res, 'viewer');
  if (!role) return;
  const { rows } = await q(
    `SELECT d.id, d.title, d.link_access, u.username AS owner, u.color AS owner_color, u.avatar AS owner_avatar
       FROM documents d JOIN users u ON u.id = d.owner_id WHERE d.id = $1`,
    [req.params.id]
  );
  let shares = [];
  if (role === 'owner') {
    shares = (await q(
      `SELECT u.username, u.color, u.avatar, p.role FROM permissions p JOIN users u ON u.id = p.user_id
        WHERE p.doc_id = $1 ORDER BY u.username`,
      [req.params.id]
    )).rows;
  }
  res.json({ ...rows[0], role, shares });
}));

app.patch('/api/docs/:id', requireAuth, wrap(async (req, res) => {
  const role = await loadDocFor(req, res, 'editor');
  if (!role) return;
  if (req.body.title !== undefined) {
    await q('UPDATE documents SET title = $2 WHERE id = $1', [req.params.id, String(req.body.title).slice(0, 120)]);
  }
  if (req.body.link_access !== undefined) {
    if (role !== 'owner') return res.status(403).json({ error: 'Only the owner can change link access' });
    if (!['none', 'view', 'edit'].includes(req.body.link_access)) return res.status(400).json({ error: 'Bad value' });
    await q('UPDATE documents SET link_access = $2 WHERE id = $1', [req.params.id, req.body.link_access]);
  }
  res.json({ ok: true });
}));

app.delete('/api/docs/:id', requireAuth, wrap(async (req, res) => {
  if (!(await loadDocFor(req, res, 'owner'))) return;
  await q('DELETE FROM documents WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// ---------- Sharing / permissions ----------
app.post('/api/docs/:id/share', requireAuth, wrap(async (req, res) => {
  if (!(await loadDocFor(req, res, 'owner'))) return;
  const role = req.body.role;
  if (!['editor', 'viewer'].includes(role)) return res.status(400).json({ error: 'Role must be editor or viewer' });
  const { rows } = await q('SELECT id FROM users WHERE username = $1', [String(req.body.username || '').toLowerCase()]);
  if (!rows.length) return res.status(404).json({ error: 'No user with that name' });
  if (rows[0].id === req.user.id) return res.status(400).json({ error: 'You already own this document' });
  await q(
    `INSERT INTO permissions (doc_id, user_id, role) VALUES ($1,$2,$3)
     ON CONFLICT (doc_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [req.params.id, rows[0].id, role]
  );
  const s = peekSession(req.params.id);
  if (s) (await s).setRole(rows[0].id, role);
  res.json({ ok: true });
}));

app.delete('/api/docs/:id/share/:username', requireAuth, wrap(async (req, res) => {
  if (!(await loadDocFor(req, res, 'owner'))) return;
  const { rows } = await q(
    `DELETE FROM permissions p USING users u
      WHERE p.user_id = u.id AND p.doc_id = $1 AND u.username = $2 RETURNING u.id`,
    [req.params.id, req.params.username]
  );
  const s = peekSession(req.params.id);
  if (s && rows.length) {
    const role = await roleFor(req.params.id, rows[0].id);
    (await s).setRole(rows[0].id, role);
  }
  res.json({ ok: true });
}));

// ---------- Revision history ----------
app.get('/api/docs/:id/revisions', requireAuth, wrap(async (req, res) => {
  if (!(await loadDocFor(req, res, 'viewer'))) return;
  const { rows } = await q(
    `SELECT r.id, r.revision, r.label, r.auto, r.created_at, u.username, u.color, u.avatar, length(r.content) AS size
       FROM revisions r LEFT JOIN users u ON u.id = r.user_id
      WHERE r.doc_id = $1 ORDER BY r.created_at DESC LIMIT 100`,
    [req.params.id]
  );
  res.json(rows);
}));

app.get('/api/docs/:id/revisions/:rid', requireAuth, wrap(async (req, res) => {
  if (!(await loadDocFor(req, res, 'viewer'))) return;
  const { rows } = await q('SELECT * FROM revisions WHERE id = $1 AND doc_id = $2', [req.params.rid, req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Not found' });
  res.json({ ...rows[0], delta: asDocument(rows[0].delta, rows[0].content) });
}));

app.post('/api/docs/:id/revisions', requireAuth, wrap(async (req, res) => {
  if (!(await loadDocFor(req, res, 'editor'))) return;
  const s = await getSession(req.params.id);
  await s.flush();
  const { rows } = await q(
    'INSERT INTO revisions (doc_id, revision, content, delta, label, user_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [req.params.id, s.revision, s.text, JSON.stringify(s.doc), String(req.body.label || 'Saved version').slice(0, 80), req.user.id]
  );
  res.json({ id: rows[0].id });
}));

app.post('/api/docs/:id/revisions/:rid/restore', requireAuth, wrap(async (req, res) => {
  if (!(await loadDocFor(req, res, 'editor'))) return;
  const { rows } = await q('SELECT content, delta, created_at FROM revisions WHERE id = $1 AND doc_id = $2', [req.params.rid, req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Not found' });
  const s = await getSession(req.params.id);
  // keep a copy of the current text first, so a restore can itself be undone
  await q(
    'INSERT INTO revisions (doc_id, revision, content, delta, label, user_id) VALUES ($1,$2,$3,$4,$5,$6)',
    [req.params.id, s.revision, s.text, JSON.stringify(s.doc), 'Before restore', req.user.id]
  );
  // one change: replace everything with the old version
  const old = asDocument(rows[0].delta, rows[0].content);
  const change = s.doc.diff(old);
  if (change.ops.length) s.applyServerOp(change, req.user, `restore:${Date.now()}`);
  res.json({ ok: true });
}));

// ---------- WebSocket: live editing ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const token = new URL(req.url, 'http://x').searchParams.get('token');
  const user = verifyToken(token);
  if (!user) return ws.close(4001, 'Not logged in');

  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  let session = null, connId = null;
  // fresh profile (colour/avatar may have changed since the token was issued)
  const profile = q('SELECT color, avatar FROM users WHERE id = $1', [user.id])
    .then(({ rows }) => { if (rows[0]) Object.assign(user, rows[0]); })
    .catch(() => {});

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'join') {
      await profile;
      if (session) session.leave(connId);
      const role = await roleFor(msg.docId, user.id).catch(() => null);
      if (!role) return ws.close(4003, 'No access to this document');
      try { session = await getSession(msg.docId); }
      catch { return ws.close(4004, 'Document not found'); }
      connId = session.join(ws, user, role, msg.revision);
      return;
    }
    if (!session) return;
    if (msg.type === 'op') session.receiveOp(connId, msg);
    else if (msg.type === 'cursor') session.cursor(connId, msg);
    else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
  });

  ws.on('close', () => { if (session) session.leave(connId); });
});

// drop connections that stopped answering (laptop closed, Wi-Fi lost…)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000);

migrate()
  .then(() => server.listen(PORT, () => console.log(`SyncPad server on http://localhost:${PORT}`)))
  .catch((e) => {
    console.error('Could not connect to PostgreSQL. Is it running? (see README)\n', e.message);
    process.exit(1);
  });
