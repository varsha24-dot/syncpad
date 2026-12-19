// Connects one document to the server over WebSocket and keeps the rich-text
// editor in sync: local edits → changes, remote changes → editor, presence,
// live cursors (with avatars) and automatic reconnection with catch-up.
import { useCallback, useEffect, useRef, useState } from 'react';
import Delta from 'quill-delta';
import { SyncClient } from './sync.js';
import { wsUrl } from './api.js';
import { avatarSrc } from './avatars.jsx';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function useCollab(docId) {
  const [status, setStatus] = useState('connecting'); // connecting | reconnecting | online | offline | error
  const [pending, setPending] = useState(false);
  const [role, setRole] = useState(null);
  const [users, setUsers] = useState([]);
  const [typing, setTyping] = useState({}); // connId -> time of their last edit
  const [notice, setNotice] = useState('');
  const [stats, setStats] = useState({ words: 0, chars: 0 });
  const [outline, setOutline] = useState([]);
  const r = useRef({
    quill: null, sync: null, ws: null, retry: 0, timer: null, closed: false,
    users: [], myCursor: null, initDoc: null, typingTimers: {}, typingAt: {}, statTimer: null,
  });

  const refreshPending = () => setPending(!!r.current.sync?.pending);
  const send = (msg) => {
    const ws = r.current.ws;
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  };

  // ---------- stats + outline (debounced) ----------
  const scheduleStats = () => {
    const s = r.current;
    clearTimeout(s.statTimer);
    s.statTimer = setTimeout(() => {
      const q = s.quill;
      if (!q) return;
      const text = q.getText();
      const words = (text.match(/\S+/g) || []).length;
      setStats({ words, chars: Math.max(0, text.length - 1) });
      const items = [];
      let index = 0;
      q.getContents().eachLine((line, attrs) => {
        if (attrs.header && attrs.header <= 3) {
          const t = line.ops.map((o) => (typeof o.insert === 'string' ? o.insert : '')).join('').trim();
          if (t) items.push({ level: attrs.header, text: t, index });
        }
        index += line.length() + 1;
      });
      setOutline(items);
    }, 250);
  };

  // ---------- remote cursors ----------
  const cursorsMod = () => r.current.quill?.getModule('cursors');

  const decorateCursor = (connId) => {
    const s = r.current;
    const u = s.users.find((x) => String(x.connId) === String(connId));
    const el = s.quill?.container.querySelector(`#ql-cursor-${connId}`);
    if (!u || !el) return;
    const src = avatarSrc(u.avatar);
    const av = el.querySelector('.ql-cursor-av');
    const want = src ? `<img src="${esc(src)}" alt="">` : esc(u.username[0].toUpperCase());
    if (av && av.dataset.v !== (src || u.username)) { av.innerHTML = want; av.dataset.v = src || u.username; }
    el.style.setProperty('--c', u.color);
  };

  const showCursor = (connId, index, length) => {
    const mod = cursorsMod();
    const s = r.current;
    const u = s.users.find((x) => String(x.connId) === String(connId));
    if (!mod || !u) return;
    const max = s.quill.getLength() - 1;
    mod.createCursor(String(connId), u.username, u.color);
    mod.moveCursor(String(connId), { index: Math.min(index, max), length: Math.max(0, Math.min(length, max - index)) });
    decorateCursor(connId);
    if (Date.now() - (s.typingAt[connId] || 0) < 2200) s.quill.container.querySelector(`#ql-cursor-${connId}`)?.classList.add('typing');
  };

  const markTyping = (connId) => {
    if (!connId) return;
    const s = r.current;
    setTyping((t) => ({ ...t, [connId]: Date.now() }));
    s.typingAt[connId] = Date.now();
    const el = s.quill?.container.querySelector(`#ql-cursor-${connId}`);
    if (el) el.classList.add('typing');
    clearTimeout(s.typingTimers[connId]);
    s.typingTimers[connId] = setTimeout(() => {
      s.quill?.container.querySelector(`#ql-cursor-${connId}`)?.classList.remove('typing');
      setTyping((t) => { const n = { ...t }; delete n[connId]; return n; });
    }, 2200);
  };

  // ---------- our own cursor ----------
  // positions only make sense against text the server already has, so while
  // our own edits are in flight we hold the cursor and send it on ack
  const flushCursor = () => {
    const s = r.current;
    if (!s.myCursor || !s.sync || s.sync.pending) return;
    send({ type: 'cursor', ...s.myCursor });
    s.myCursor = null;
  };
  const queueCursor = (range) => {
    const s = r.current;
    if (!range) return;
    s.myCursor = { index: range.index, length: range.length };
    clearTimeout(s.cursorTimer);
    s.cursorTimer = setTimeout(flushCursor, 40);
  };

  // ---------- applying server state ----------
  const canEdit = (rl) => rl === 'owner' || rl === 'editor';

  const loadDoc = (doc) => {
    const s = r.current;
    s.initDoc = doc;
    if (!s.quill) return;
    const sel = s.quill.getSelection();
    s.quill.setContents(new Delta(doc.ops), 'silent');
    s.quill.history.clear();
    if (sel) s.quill.setSelection(Math.min(sel.index, s.quill.getLength() - 1), 0, 'silent');
    scheduleStats();
  };

  const makeSync = (revision) =>
    new SyncClient(revision, {
      send: (rev, op, opId) => { send({ type: 'op', revision: rev, op: { ops: op.ops }, opId }); refreshPending(); },
      applyRemote: (change) => {
        r.current.quill?.updateContents(change, 'api');
        scheduleStats();
      },
    });

  const connect = useCallback(() => {
    const s = r.current;
    if (s.closed) return;
    setStatus(s.sync ? 'reconnecting' : 'connecting');
    const ws = new WebSocket(wsUrl());
    s.ws = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'join', docId, revision: s.sync ? s.sync.revision : undefined }));
    };

    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      switch (m.type) {
        case 'init':
          if (s.sync?.pending) setNotice('You were offline too long; the latest version was loaded.');
          s.sync = makeSync(m.revision);
          loadDoc(m.doc);
          break;
        case 'catchup':
          s.sync.catchUp(m.ops);
          s.sync.resend();
          if (m.ops.length) setNotice(`Synced ${m.ops.length} change${m.ops.length > 1 ? 's' : ''} made while you were away.`);
          break;
        case 'ack':
          s.sync.serverAck();
          flushCursor();
          break;
        case 'op':
          s.sync.serverOp(new Delta(m.op.ops));
          markTyping(m.connId);
          break;
        case 'presence': {
          s.users = m.users;
          setUsers(m.users);
          const alive = new Set(m.users.map((u) => String(u.connId)));
          const mod = cursorsMod();
          if (mod) {
            for (const c of mod.cursors()) if (!alive.has(c.id)) mod.removeCursor(c.id);
            for (const c of mod.cursors()) decorateCursor(c.id);
          }
          break;
        }
        case 'cursor':
          if (s.sync) showCursor(m.connId, s.sync.toLocal(m.index), m.length);
          break;
        case 'role':
          setRole(m.role);
          s.quill?.enable(canEdit(m.role));
          setNotice(m.role ? `Your access changed to ${m.role}.` : 'Your access was removed.');
          break;
        case 'resync':
          s.sync = null;
          ws.close();
          break;
        case 'error':
          setNotice(m.message);
          break;
      }
      if (m.type === 'init' || m.type === 'catchup') {
        s.users = m.users;
        setRole(m.role);
        setUsers(m.users);
        setStatus('online');
        s.quill?.enable(canEdit(m.role));
        s.role = m.role;
        s.retry = 0;
      }
      refreshPending();
    };

    ws.onclose = (e) => {
      if (s.ws !== ws) return;
      cursorsMod()?.clearCursors();
      if ([4001, 4003, 4004].includes(e.code)) {
        setStatus('error');
        s.quill?.enable(false);
        setNotice(e.reason || 'Connection refused');
        return;
      }
      if (s.closed) return;
      setStatus('offline');
      const delay = Math.min(1000 * 2 ** s.retry++, 10000); // 1s, 2s, 4s … max 10s
      s.timer = setTimeout(connect, delay);
    };
  }, [docId]);

  useEffect(() => {
    const s = r.current;
    s.closed = false;
    connect();
    const online = () => { clearTimeout(s.timer); if (s.ws?.readyState !== 1) connect(); };
    window.addEventListener('online', online);
    return () => {
      s.closed = true;
      clearTimeout(s.timer);
      window.removeEventListener('online', online);
      s.ws?.close();
    };
  }, [connect]);

  // The editor component hands us its Quill instance
  const attach = useCallback((quill) => {
    const s = r.current;
    s.quill = quill;
    if (!quill) return;
    quill.enable(false);
    if (s.initDoc) loadDoc(s.initDoc);
    if (s.role) quill.enable(canEdit(s.role));

    quill.on('text-change', (delta, _old, source) => {
      scheduleStats();
      if (source !== 'user' || !s.sync) return;
      s.sync.applyLocal(new Delta(delta.ops));
      refreshPending();
      queueCursor(quill.getSelection());
    });
    quill.on('selection-change', (range) => queueCursor(range));
  }, []);

  return { status, pending, role, users, typing, notice, setNotice, stats, outline, attach };
}
