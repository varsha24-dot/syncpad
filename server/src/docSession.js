// One DocSession per open document. It is the single source of truth while
// people are editing: it orders incoming changes, transforms late ones,
// broadcasts them, and writes everything to PostgreSQL in the background.
//
// Documents and changes are Quill Deltas (rich text with formatting).
import { q } from './db.js';
import { Delta, deltaToText, checkOps, baseLength, isDocument, asDocument, MAX_DOC_LENGTH } from './rich.js';

const HISTORY_KEEP = 1000;   // changes kept in memory for reconnect catch-up
const AUTO_SNAPSHOT = 150;   // automatic version every N changes

const sessions = new Map(); // docId -> Promise<DocSession>

export function getSession(docId) {
  if (!sessions.has(docId)) {
    const p = DocSession.load(docId).catch((e) => { sessions.delete(docId); throw e; });
    sessions.set(docId, p);
  }
  return sessions.get(docId);
}

export function peekSession(docId) {
  return sessions.get(docId);
}

// A user changed their avatar: update every open document they are in.
export async function updateUserEverywhere(userId, patch) {
  for (const p of sessions.values()) {
    const s = await p.catch(() => null);
    if (!s) continue;
    let changed = false;
    for (const c of s.conns.values()) {
      if (c.user.id === userId) { Object.assign(c.user, patch); changed = true; }
    }
    if (changed) s.broadcast({ type: 'presence', users: s.presence() });
  }
}

let connSeq = 0;

export class DocSession {
  static async load(docId) {
    const { rows } = await q('SELECT id, content, delta, revision FROM documents WHERE id = $1', [docId]);
    if (!rows.length) throw new Error('Document not found');
    const s = new DocSession(rows[0]);
    if (!rows[0].delta) {
      // first open since the rich-text upgrade: convert the old plain text
      await q('UPDATE documents SET delta = $2 WHERE id = $1', [docId, JSON.stringify(s.doc)]);
      return s; // old plain-text ops can't be replayed onto rich text
    }
    const ops = await q(
      `SELECT revision, op, op_id, user_id FROM operations
        WHERE doc_id = $1 AND (op ? 'ops') ORDER BY revision DESC LIMIT $2`,
      [docId, HISTORY_KEEP]
    );
    const hist = ops.rows.reverse();
    // only keep an unbroken run that ends at the current revision
    let start = hist.length;
    for (let i = hist.length - 1; i >= 0; i--) {
      if (hist[i].revision !== s.revision - (hist.length - 1 - i)) break;
      start = i;
    }
    const run = hist.slice(start);
    if (run.length) {
      s.historyBase = run[0].revision - 1;
      s.history = run.map((r) => ({ op: r.op, opId: r.op_id, userId: r.user_id }));
    }
    return s;
  }

  constructor(row) {
    this.id = row.id;
    this.doc = asDocument(row.delta, row.content);
    if (!isDocument(this.doc)) this.doc = this.doc.insert('\n');
    this.revision = row.revision;
    this.history = [];          // history[i] turns revision historyBase+i into +i+1
    this.historyBase = row.revision;
    this.conns = new Map();     // connId -> { ws, user, role, cursor }
    this.writes = Promise.resolve();
    this.sinceSnapshot = 0;
  }

  get text() { return deltaToText(this.doc); }

  send(ws, msg) {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  broadcast(msg, exceptConnId) {
    for (const [id, c] of this.conns) if (id !== exceptConnId) this.send(c.ws, msg);
  }

  presence() {
    return [...this.conns.entries()].map(([connId, c]) => ({
      connId, id: c.user.id, username: c.user.username, color: c.user.color, avatar: c.user.avatar || null, role: c.role,
    }));
  }

  join(ws, user, role, sinceRev) {
    const connId = ++connSeq;
    this.conns.set(connId, { ws, user, role, cursor: null });
    const base = { docId: this.id, revision: this.revision, role, connId, users: this.presence() };

    const canCatchUp =
      Number.isInteger(sinceRev) && sinceRev >= this.historyBase && sinceRev <= this.revision;
    if (canCatchUp) {
      this.send(ws, { type: 'catchup', ...base, ops: this.history.slice(sinceRev - this.historyBase) });
    } else {
      this.send(ws, { type: 'init', ...base, doc: this.doc });
    }
    // tell the newcomer where everyone already is
    for (const [id, c] of this.conns) {
      if (id !== connId && c.cursor && c.cursor.revision === this.revision) {
        this.send(ws, { type: 'cursor', connId: id, index: c.cursor.index, length: c.cursor.length });
      }
    }
    this.broadcast({ type: 'presence', users: this.presence() }, connId);
    return connId;
  }

  leave(connId) {
    if (!this.conns.delete(connId)) return;
    this.broadcast({ type: 'presence', users: this.presence() });
    if (this.conns.size === 0) {
      this.writes.then(() => {
        if (this.conns.size === 0 && sessions.get(this.id)) sessions.delete(this.id);
      });
    }
  }

  setRole(userId, role) {
    for (const c of this.conns.values()) {
      if (c.user.id === userId) {
        c.role = role;
        this.send(c.ws, { type: 'role', role });
        if (!role) c.ws.close(4003, 'Access removed');
      }
    }
    this.broadcast({ type: 'presence', users: this.presence() });
  }

  receiveOp(connId, { revision, op, opId }) {
    const conn = this.conns.get(connId);
    if (!conn) return;
    if (conn.role !== 'owner' && conn.role !== 'editor') {
      return this.send(conn.ws, { type: 'error', message: 'You only have view access' });
    }
    if (!Number.isInteger(revision) || revision < this.historyBase || revision > this.revision) {
      return this.send(conn.ws, { type: 'resync', reason: 'revision out of range' });
    }
    if (this.history.some((h) => h.opId === opId)) return; // duplicate after reconnect

    let change;
    try {
      change = checkOps(op?.ops);
      // shift the change past everything that happened since the client's revision
      for (const h of this.history.slice(revision - this.historyBase)) {
        change = new Delta(h.op.ops).transform(change, true);
      }
      if (baseLength(change) > this.doc.length()) throw new Error('change is longer than the document');
      const next = this.doc.compose(change);
      if (!isDocument(next)) throw new Error('document must end with a newline');
      if (next.length() > MAX_DOC_LENGTH) {
        return this.send(conn.ws, { type: 'resync', reason: 'Document is too large' });
      }
      this.doc = next;
    } catch (e) {
      return this.send(conn.ws, { type: 'resync', reason: e.message });
    }
    this.commit(change, opId, conn.user, connId);
  }

  // Apply a change that is already based on the current revision
  // (used when restoring an old version).
  applyServerOp(change, user, opId) {
    this.doc = this.doc.compose(change);
    this.commit(change, opId, user, null);
  }

  commit(change, opId, user, fromConnId) {
    this.revision++;
    const entry = { op: { ops: change.ops }, opId, userId: user.id };
    this.history.push(entry);
    if (this.history.length > HISTORY_KEEP) {
      this.history.shift();
      this.historyBase++;
    }
    for (const c of this.conns.values()) if (c.cursor) c.cursor = null; // stale now

    for (const [id, c] of this.conns) {
      if (id === fromConnId) this.send(c.ws, { type: 'ack', revision: this.revision, opId });
      else this.send(c.ws, { type: 'op', revision: this.revision, op: entry.op, opId, author: user.username, connId: fromConnId });
    }

    const rev = this.revision, doc = this.doc, text = this.text;
    const snapshot = ++this.sinceSnapshot >= AUTO_SNAPSHOT;
    if (snapshot) this.sinceSnapshot = 0;
    this.writes = this.writes
      .then(async () => {
        await q(
          'INSERT INTO operations (doc_id, revision, op, op_id, user_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
          [this.id, rev, JSON.stringify(entry.op), opId, user.id]
        );
        await q(
          'UPDATE documents SET content = $2, delta = $3, revision = $4, updated_at = now() WHERE id = $1',
          [this.id, text, JSON.stringify(doc), rev]
        );
        if (snapshot) {
          await q(
            'INSERT INTO revisions (doc_id, revision, content, delta, label, user_id, auto) VALUES ($1,$2,$3,$4,$5,$6,true)',
            [this.id, rev, text, JSON.stringify(doc), 'Autosave', user.id]
          );
        }
      })
      .catch((e) => console.error('[db] failed to persist change', e));
  }

  cursor(connId, { index, length }) {
    const conn = this.conns.get(connId);
    if (!conn || !Number.isInteger(index) || index < 0) return;
    conn.cursor = { index, length: Number.isInteger(length) && length > 0 ? length : 0, revision: this.revision };
    this.broadcast({ type: 'cursor', connId, index: conn.cursor.index, length: conn.cursor.length }, connId);
  }

  flush() {
    return this.writes;
  }
}
