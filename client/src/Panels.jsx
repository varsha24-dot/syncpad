import { useEffect, useRef, useState } from 'react';
import { setupQuill } from './editorSetup.js';
import { api } from './api.js';
import { Avatar } from './avatars.jsx';
import { Icon } from './icons.jsx';

export const ago = (d) => {
  const s = (Date.now() - new Date(d)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(d).toLocaleDateString();
};

export function SharePanel({ docId, onClose }) {
  const [doc, setDoc] = useState(null);
  const [name, setName] = useState('');
  const [role, setRole] = useState('editor');
  const [msg, setMsg] = useState('');
  const [copied, setCopied] = useState(false);

  const load = () => api(`/docs/${docId}`).then(setDoc).catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, [docId]);

  const add = async (e) => {
    e.preventDefault();
    try {
      await api(`/docs/${docId}/share`, { body: { username: name.trim(), role } });
      setName(''); setMsg(''); load();
    } catch (err) { setMsg(err.message); }
  };
  const change = async (username, r) => { await api(`/docs/${docId}/share`, { body: { username, role: r } }); load(); };
  const remove = async (username) => { await api(`/docs/${docId}/share/${username}`, { method: 'DELETE' }); load(); };
  const setLink = async (v) => { await api(`/docs/${docId}`, { method: 'PATCH', body: { link_access: v } }); load(); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(location.href); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch {}
  };

  return (
    <aside className="panel">
      <header><h2><Icon name="users" /> Share</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button></header>
      {!doc ? <p className="muted">Loading…</p> : (
        <>
          <form className="invite" onSubmit={add}>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add people by username" required aria-label="Username" />
            <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Access">
              <option value="editor">Can edit</option>
              <option value="viewer">Can view</option>
            </select>
            <button className="btn">Invite</button>
          </form>
          {msg && <p className="error">{msg}</p>}

          <h3>People with access</h3>
          <ul className="people">
            <li>
              <Avatar user={{ username: doc.owner, color: doc.owner_color, avatar: doc.owner_avatar }} size={34} />
              <span className="pname">{doc.owner}</span>
              <span className="chip owner">Owner</span>
            </li>
            {doc.shares.map((s) => (
              <li key={s.username}>
                <Avatar user={s} size={34} />
                <span className="pname">{s.username}</span>
                <select value={s.role} onChange={(e) => change(s.username, e.target.value)} aria-label={`${s.username}'s access`}>
                  <option value="editor">Can edit</option>
                  <option value="viewer">Can view</option>
                </select>
                <button className="icon-btn" onClick={() => remove(s.username)} aria-label={`Remove ${s.username}`}><Icon name="trash" size={16} /></button>
              </li>
            ))}
          </ul>

          <h3>General access</h3>
          <div className="link-row">
            <span className="link-ic"><Icon name="link" /></span>
            <div className="grow">
              <select value={doc.link_access} onChange={(e) => setLink(e.target.value)} aria-label="Link access">
                <option value="none">Only people added</option>
                <option value="view">Anyone with the link can view</option>
                <option value="edit">Anyone with the link can edit</option>
              </select>
              <small>Visitors still need a SyncPad account.</small>
            </div>
          </div>
          <button className="btn ghost wide" onClick={copy}><Icon name={copied ? 'check' : 'link'} /> {copied ? 'Link copied' : 'Copy link'}</button>
        </>
      )}
    </aside>
  );
}

// read-only rendering of an old version, with its formatting
function RevisionView({ delta }) {
  const el = useRef(null);
  useEffect(() => {
    const Quill = setupQuill();
    el.current.innerHTML = '';
    const host = document.createElement('div');
    el.current.appendChild(host);
    const q = new Quill(host, { theme: 'snow', readOnly: true, modules: { toolbar: false } });
    q.setContents(delta, 'silent');
  }, [delta]);
  return <div className="rev-view page-mini" ref={el} />;
}

export function HistoryPanel({ docId, canEdit, onClose }) {
  const [list, setList] = useState([]);
  const [preview, setPreview] = useState(null);
  const [label, setLabel] = useState('');

  const load = () => api(`/docs/${docId}/revisions`).then(setList);
  useEffect(() => { load(); }, [docId]);

  const save = async (e) => {
    e.preventDefault();
    await api(`/docs/${docId}/revisions`, { body: { label: label || 'Saved version' } });
    setLabel(''); load();
  };
  const open = async (id) => setPreview(await api(`/docs/${docId}/revisions/${id}`));
  const restore = async () => {
    await api(`/docs/${docId}/revisions/${preview.id}/restore`, { body: {} });
    setPreview(null); load();
  };

  return (
    <aside className="panel">
      <header><h2><Icon name="history" /> Version history</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button></header>
      {canEdit && (
        <form className="invite" onSubmit={save}>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name this version" aria-label="Version name" />
          <button className="btn"><Icon name="save" size={16} /> Save</button>
        </form>
      )}
      {preview ? (
        <div className="preview">
          <button className="btn ghost sm" onClick={() => setPreview(null)}><Icon name="back" size={16} /> All versions</button>
          <div className="pv-head"><b>{preview.label}</b><small>Revision {preview.revision} · {ago(preview.created_at)}</small></div>
          <RevisionView delta={preview.delta} />
          {canEdit && <button className="btn wide" onClick={restore}><Icon name="restore" size={16} /> Restore this version</button>}
        </div>
      ) : (
        <ol className="timeline">
          {list.length === 0 && <li className="muted empty">No versions yet. SyncPad saves one automatically every 100 edits, or you can name one above.</li>}
          {list.map((r) => (
            <li key={r.id}>
              <button onClick={() => open(r.id)}>
                <Avatar user={r} size={28} />
                <span className="grow">
                  <b>{r.label}</b>
                  <small>{r.username} · {ago(r.created_at)} · rev {r.revision}</small>
                </span>
                {r.auto && <span className="chip">Auto</span>}
              </button>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
