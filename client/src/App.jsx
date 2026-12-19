import { useEffect, useMemo, useRef, useState } from 'react';
import { api, auth, convertFile, downloadDoc, EXPORTS, UPLOAD_ACCEPT, MAX_UPLOAD_MB } from './api.js';
import { useCollab } from './useCollab.js';
import RichEditor from './RichEditor.jsx';
import { htmlToDelta, setupQuill } from './editorSetup.js';
import { SharePanel, HistoryPanel, ago } from './Panels.jsx';
import ProfileModal from './ProfileModal.jsx';
import { Avatar, PRESETS } from './avatars.jsx';
import { Icon } from './icons.jsx';

function useHash() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const f = () => setHash(location.hash);
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return hash;
}

export default function App() {
  const hash = useHash();
  const [user, setUser] = useState(auth.user);
  const [profile, setProfile] = useState(false);

  // refresh avatar/colour from the server once per load
  useEffect(() => {
    if (!auth.token) return;
    api('/me').then((me) => { auth.save({ token: auth.token, user: me }); setUser(me); }).catch(() => {});
  }, []);

  if (!user || !auth.token) return <Login onDone={setUser} />;
  const logout = () => { auth.clear(); setUser(null); setProfile(false); };
  const m = hash.match(/^#\/doc\/([0-9a-f-]{36})/);
  const openProfile = () => setProfile(true);

  return (
    <>
      {m
        ? <EditorPage key={m[1]} docId={m[1]} user={user} openProfile={openProfile} />
        : <DocList user={user} openProfile={openProfile} />}
      {profile && <ProfileModal user={user} onClose={() => setProfile(false)} onSaved={setUser} onLogout={logout} />}
    </>
  );
}

function Logo({ small }) {
  return (
    <span className={'logo' + (small ? ' small' : '')}>
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <rect x="4" y="3" width="18" height="24" rx="4" fill="#2a2347" stroke="#b8a4ff" strokeWidth="2" />
        <path d="M9 10h8M9 15h6M9 20h7" stroke="#b8a4ff" strokeWidth="2" strokeLinecap="round" />
        <circle cx="24" cy="23" r="6" fill="#f0a6ca" stroke="#0f0d17" strokeWidth="2.5" />
      </svg>
      {!small && <b>SyncPad</b>}
    </span>
  );
}

/* ---------------- Login ---------------- */
function Login({ onDone }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ username: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const data = await api(`/auth/${mode}`, { body: form });
      auth.save(data);
      onDone(data.user);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <main className="auth">
      <section className="auth-art" aria-hidden="true">
        <Logo />
        <div className="mock">
          <div className="mock-bar"><span /><span /><span /></div>
          <p className="l1">Product launch plan</p>
          <p className="l2">Goals for this quarter<span className="mc" style={{ '--c': '#f0a6ca' }}><img src={PRESETS[1].src} alt="" /><em>maya</em></span></p>
          <p className="l3" />
          <p className="l4"><span className="hl" />Beta invites go out Monday<span className="mc" style={{ '--c': '#7dd3fc' }}><img src={PRESETS[6].src} alt="" /><em>arjun</em></span></p>
          <p className="l3 short" />
        </div>
        <h1>Write together,<br />in real time.</h1>
        <p>Live cursors, instant sync, version history and sharing controls, all in one calm workspace.</p>
      </section>
      <section className="auth-form">
        <form onSubmit={submit} className="card">
          <h2>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h2>
          <p className="muted">{mode === 'login' ? 'Log in to open your documents.' : 'It takes ten seconds.'}</p>
          <label>Username<input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} autoFocus required autoComplete="username" /></label>
          <label>Password<input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
          {err && <p className="error">{err}</p>}
          <button className="btn wide" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}</button>
          <p className="switch">
            {mode === 'login' ? 'New to SyncPad?' : 'Already have an account?'}{' '}
            <button type="button" className="linkish" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setErr(''); }}>
              {mode === 'login' ? 'Create an account' : 'Log in'}
            </button>
          </p>
        </form>
      </section>
    </main>
  );
}

/* ---------------- Document list ---------------- */
function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function DocList({ user, openProfile }) {
  const [docs, setDocs] = useState(null);
  const [title, setTitle] = useState('');
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('all');
  const [confirm, setConfirm] = useState(null);
  const [upload, setUpload] = useState(null); // { name, error? }
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef(null);
  const dragDepth = useRef(0);
  const load = () => api('/docs').then(setDocs);
  useEffect(() => { load(); }, []);

  const send = async (file) => {
    if (!file) return;
    setUpload({ name: file.name });
    try {
      const { title, html } = await convertFile(file);       // server reads the file
      const delta = htmlToDelta(html);                        // browser turns it into rich text
      const d = await api('/docs', { body: { title, delta, label: `Uploaded ${file.name}`.slice(0, 80) } });
      sessionStorage.setItem('syncpad.justUploaded', d.id); // open Share right away
      location.hash = `#/doc/${d.id}`;
    } catch (e) {
      setUpload({ name: file.name, error: e.message });
    }
  };
  const dragProps = {
    onDragEnter: (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); dragDepth.current++; setDragging(true); } },
    onDragOver: (e) => { if (dragging) e.preventDefault(); },
    onDragLeave: () => { if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } },
    onDrop: (e) => { e.preventDefault(); dragDepth.current = 0; setDragging(false); send(e.dataTransfer.files[0]); },
  };

  const create = async (e) => {
    e.preventDefault();
    const d = await api('/docs', { body: { title: title.trim() || 'Untitled document' } });
    location.hash = `#/doc/${d.id}`;
  };
  const del = async (id) => { await api(`/docs/${id}`, { method: 'DELETE' }); setConfirm(null); load(); };

  const shown = useMemo(() => (docs || []).filter((d) =>
    (tab === 'all' || (tab === 'mine' ? d.role === 'owner' : d.role !== 'owner')) &&
    d.title.toLowerCase().includes(query.toLowerCase())
  ), [docs, tab, query]);

  return (
    <div className="shell" {...dragProps}>
      {dragging && (
        <div className="drop-overlay">
          <div><Icon name="upload" size={40} /><b>Drop to upload</b><span>Word, PDF, text, Markdown, HTML or RTF · up to {MAX_UPLOAD_MB} MB</span></div>
        </div>
      )}
      {upload && (
        <div className={'upload-toast' + (upload.error ? ' bad' : '')} role="status">
          <Icon name={upload.error ? 'x' : 'file'} />
          <div className="grow">
            <b>{upload.error ? 'Upload failed' : `Uploading ${upload.name}…`}</b>
            {upload.error ? <small>{upload.error}</small> : <span className="bar"><i /></span>}
          </div>
          {upload.error && <button className="icon-btn" onClick={() => setUpload(null)} aria-label="Dismiss"><Icon name="x" size={16} /></button>}
        </div>
      )}
      <header className="topbar">
        <Logo />
        <label className="search">
          <Icon name="search" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search documents" aria-label="Search documents" />
        </label>
        <button className="me" onClick={openProfile} aria-label="Your profile">
          <Avatar user={user} size={34} ring />
          <span>{user.username}</span>
        </button>
      </header>

      <main className="home">
        <section className="hero">
          <div>
            <h1>{greeting()}, {user.username}</h1>
            <p className="muted">Start a new document or pick up where you left off.</p>
          </div>
          <div className="actions">
            <form className="new" onSubmit={create}>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name your new document" aria-label="New document title" />
              <button className="btn"><Icon name="plus" /> New document</button>
            </form>
            <button className="btn ghost" onClick={() => fileInput.current.click()} disabled={upload && !upload.error}>
              <Icon name="upload" /> Upload file
            </button>
            <input ref={fileInput} type="file" accept={UPLOAD_ACCEPT} hidden onChange={(e) => { send(e.target.files[0]); e.target.value = ''; }} />
          </div>
        </section>

        <nav className="tabs" aria-label="Filter">
          {[['all', 'All'], ['mine', 'Owned by me'], ['shared', 'Shared with me']].map(([k, l]) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
          ))}
          <span className="count">{shown.length} document{shown.length === 1 ? '' : 's'}</span>
        </nav>

        {!docs ? <p className="muted">Loading…</p> : shown.length === 0 ? (
          <div className="empty-state">
            <Icon name="doc" size={40} />
            <b>{docs.length ? 'No documents match' : 'No documents yet'}</b>
            <p className="muted">{docs.length ? 'Try another search or filter.' : 'Create one above, or drag a Word, PDF or text file anywhere on this page.'}</p>
          </div>
        ) : (
          <ul className="grid">
            {shown.map((d) => (
              <li key={d.id} className="doc-card">
                <a href={`#/doc/${d.id}`}>
                  <div className="thumb"><p>{d.preview || 'Empty document'}</p></div>
                  <div className="meta">
                    <b>{d.title}</b>
                    <div className="by">
                      <Avatar user={{ username: d.owner, color: d.owner_color, avatar: d.owner_avatar }} size={22} />
                      <span>{d.role === 'owner' ? 'You' : d.owner} · {ago(d.updated_at)}</span>
                    </div>
                  </div>
                </a>
                <span className={'chip ' + d.role}>{d.role}</span>
                {d.role === 'owner' && (confirm === d.id ? (
                  <div className="confirm">
                    <span>Delete for everyone?</span>
                    <button className="btn danger sm" onClick={() => del(d.id)}>Delete</button>
                    <button className="btn ghost sm" onClick={() => setConfirm(null)}>Keep</button>
                  </div>
                ) : (
                  <button className="icon-btn del" onClick={() => setConfirm(d.id)} aria-label={`Delete ${d.title}`}><Icon name="trash" size={16} /></button>
                ))}
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

/* ---------------- Editor ---------------- */
const STATUS = {
  connecting: 'Connecting',
  reconnecting: 'Reconnecting',
  online: 'Saved',
  offline: 'Offline · edits will sync',
  error: 'Disconnected',
};

function EditorPage({ docId, user, openProfile }) {
  const collab = useCollab(docId);
  const [meta, setMeta] = useState(null);
  const [panel, setPanel] = useState(null);
  const [menu, setMenu] = useState(false);
  const [toast, setToast] = useState('');
  const [outlineOpen, setOutlineOpen] = useState(() => window.innerWidth > 1100);
  const [paper, setPaper] = useState(() => { try { return localStorage.getItem('syncpad.paper') || 'light'; } catch { return 'light'; } });
  const canEdit = collab.role === 'owner' || collab.role === 'editor';
  const togglePaper = () => {
    const next = paper === 'light' ? 'dark' : 'light';
    setPaper(next);
    try { localStorage.setItem('syncpad.paper', next); } catch {}
  };
  const jumpTo = (index) => {
    const el = document.querySelector('.page .ql-container');
    const q = el && setupQuill().find(el);
    if (!q) return;
    q.setSelection(index, 0, 'user');
    const b = q.getBounds(index);
    const sc = el.closest('.page-scroll');
    if (sc) sc.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop + b.top - 90), behavior: 'smooth' });
  };

  // just uploaded? open Share so the owner can invite people straight away
  useEffect(() => {
    if (sessionStorage.getItem('syncpad.justUploaded') === docId) {
      sessionStorage.removeItem('syncpad.justUploaded');
      setPanel('share');
      setToast('Upload complete. Invite people below to give them access.');
    }
  }, [docId]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 4500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!menu) return;
    const close = (e) => { if (!e.target.closest('.dl')) setMenu(false); };
    const esc = (e) => e.key === 'Escape' && setMenu(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [menu]);

  const download = async (fmt) => {
    setMenu(false);
    setToast('Preparing your download…');
    try {
      const name = await downloadDoc(docId, fmt, meta?.title);
      setToast(`Downloaded ${name}`);
    } catch (e) { setToast(e.message); }
  };

  useEffect(() => { api(`/docs/${docId}`).then(setMeta).catch(() => {}); }, [docId]);
  useEffect(() => {
    if (!collab.notice) return;
    const t = setTimeout(() => collab.setNotice(''), 4000);
    return () => clearTimeout(t);
  }, [collab.notice]);

  const rename = (title) => {
    setMeta({ ...meta, title });
    api(`/docs/${docId}`, { method: 'PATCH', body: { title } });
  };

  // one entry per person (a person may have two tabs open)
  const people = [];
  const seen = new Set();
  for (const u of collab.users) {
    if (seen.has(u.id)) continue;
    seen.add(u.id);
    const conns = collab.users.filter((x) => x.id === u.id).map((x) => String(x.connId));
    people.push({ ...u, typing: conns.some((c) => collab.typing[c]), me: u.id === user.id });
  }
  const typers = people.filter((p) => p.typing && !p.me).map((p) => p.username);
  const { words, chars } = collab.stats;
  const minutes = Math.max(1, Math.round(words / 220));
  const stat = collab.status === 'online' && collab.pending ? 'Saving' : STATUS[collab.status];

  return (
    <div className="shell doc">
      <header className="topbar">
        <a href="#/" className="icon-btn" aria-label="All documents"><Icon name="back" /></a>
        <Logo small />
        <div className="titlebox">
          <input className="title" value={meta?.title || ''} size={Math.max(8, (meta?.title || '').length + 1)} disabled={!canEdit} onChange={(e) => rename(e.target.value)} aria-label="Document title" />
          <span className={'status ' + (collab.pending && collab.status === 'online' ? 'saving' : collab.status)}>
            <i />{stat}
          </span>
        </div>

        <div className="presence">
          {typers.length > 0 && (
            <span className="typing-note">
              {typers.length === 1 ? `${typers[0]} is typing` : `${typers.length} people are typing`}
              <span className="dots"><i /><i /><i /></span>
            </span>
          )}
          <div className="stack">
            {people.slice(0, 5).map((u) => (
              <span key={u.id} className={'p' + (u.typing ? ' typing' : '')}>
                <Avatar user={u} size={34} ring title={`${u.username}${u.me ? ' (you)' : ''} · ${u.role}`} />
              </span>
            ))}
            {people.length > 5 && <span className="more">+{people.length - 5}</span>}
          </div>
        </div>

        <div className="dl">
          <button className={'btn ghost' + (menu ? ' on' : '')} onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu}>
            <Icon name="download" size={16} /> <span className="hide-sm">Download</span> <Icon name="chev" size={14} />
          </button>
          {menu && (
            <div className="menu" role="menu">
              <small>Download as</small>
              {EXPORTS.map((f) => (
                <button key={f.id} role="menuitem" onClick={() => download(f.id)}>
                  <span className={'fbadge f-' + f.id}>{f.ext.slice(1)}</span>
                  <span className="grow">{f.label}</span>
                  <small>{f.ext}</small>
                </button>
              ))}
            </div>
          )}
        </div>
        <button className={'icon-btn' + (panel === 'history' ? ' on' : '')} onClick={() => setPanel(panel === 'history' ? null : 'history')} aria-label="Version history" title="Version history"><Icon name="history" /></button>
        {collab.role === 'owner' && (
          <button className="btn" onClick={() => setPanel(panel === 'share' ? null : 'share')}><Icon name="share" size={16} /> Share</button>
        )}
        <button className="me compact" onClick={openProfile} aria-label="Your profile"><Avatar user={user} size={34} /></button>
      </header>

      {collab.role === 'viewer' && <div className="banner"><Icon name="eye" size={16} /> You have view-only access. Ask the owner if you need to edit.</div>}

      <div className="workspace">
        <aside className={'outline' + (outlineOpen ? ' open' : '')} aria-label="Document outline">
          <button className="outline-toggle" onClick={() => setOutlineOpen(!outlineOpen)} aria-expanded={outlineOpen} title={outlineOpen ? 'Hide outline' : 'Show outline'}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"><path d="M4 6h16M4 12h10M4 18h13" /></svg>
            {outlineOpen && <span>Outline</span>}
          </button>
          {outlineOpen && (
            collab.outline.length ? (
              <ol>
                {collab.outline.map((h, i) => (
                  <li key={i} className={'lv' + h.level}><button onClick={() => jumpTo(h.index)}>{h.text}</button></li>
                ))}
              </ol>
            ) : <p className="muted">Headings you add (Heading 1–3) appear here so you can jump between sections.</p>
          )}
        </aside>
        <div className="canvas">
          <RichEditor collab={collab} readOnly={!canEdit || collab.status === 'error'} paper={paper} />
          <div className="footbar">
            <span>{words.toLocaleString()} words</span>
            <span>{chars.toLocaleString()} characters</span>
            <span>{minutes} min read</span>
            <span className="grow" />
            <button className="paper-toggle" onClick={togglePaper} title="Switch page colour">
              <span className={'sw ' + paper} />{paper === 'light' ? 'Light page' : 'Dark page'}
            </button>
            <span className={'role-chip ' + collab.role}>{collab.role || '…'}</span>
          </div>
        </div>
        {panel === 'share' && <SharePanel docId={docId} onClose={() => setPanel(null)} />}
        {panel === 'history' && <HistoryPanel docId={docId} canEdit={canEdit} onClose={() => setPanel(null)} />}
      </div>
      {(toast || collab.notice) && <div className="toast" role="status">{toast || collab.notice}</div>}
    </div>
  );
}
