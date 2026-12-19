import { useEffect, useRef, useState } from 'react';
import { api, auth } from './api.js';
import { Avatar, PRESETS, photoToAvatar } from './avatars.jsx';
import { Icon } from './icons.jsx';

export default function ProfileModal({ user, onClose, onSaved, onLogout }) {
  const [avatar, setAvatar] = useState(user.avatar || null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const file = useRef(null);

  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const usePhoto = async (f) => {
    if (!f) return;
    setErr('');
    try { setAvatar(await photoToAvatar(f)); } catch (e) { setErr(e.message); }
  };

  const save = async () => {
    setBusy(true); setErr('');
    try {
      const me = await api('/me', { method: 'PATCH', body: { avatar } });
      auth.save({ token: auth.token, user: me });
      onSaved(me);
      onClose();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  const isPhoto = avatar?.startsWith('data:');

  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="pf-title">
        <header>
          <h2 id="pf-title">Your profile</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </header>

        <div className="pf-hero">
          <Avatar user={{ ...user, avatar }} size={96} ring />
          <div>
            <b>{user.username}</b>
            <p>Your avatar marks your cursor and appears in the people list of every document you open.</p>
          </div>
        </div>

        <div
          className={'drop' + (drag ? ' over' : '')}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); usePhoto(e.dataTransfer.files[0]); }}
        >
          <Icon name="image" />
          <span>Drop a photo here or</span>
          <button className="btn ghost sm" onClick={() => file.current.click()}>Upload photo</button>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => usePhoto(e.target.files[0])} />
          {isPhoto && <button className="btn ghost sm" onClick={() => setAvatar(null)}>Remove</button>}
        </div>

        <h3>Or pick a character</h3>
        <div className="presets">
          {PRESETS.map((p) => (
            <button key={p.id} className={'preset' + (avatar === p.id ? ' on' : '')} onClick={() => setAvatar(p.id)} aria-label={`Avatar ${p.id.slice(7)}`} aria-pressed={avatar === p.id}>
              <img src={p.src} alt="" />
            </button>
          ))}
          <button className={'preset initial' + (!avatar ? ' on' : '')} onClick={() => setAvatar(null)} aria-pressed={!avatar} style={{ '--c': user.color }}>
            {user.username[0].toUpperCase()}
          </button>
        </div>

        {err && <p className="error">{err}</p>}
        <footer>
          <button className="btn ghost" onClick={onLogout}><Icon name="logout" /> Log out</button>
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save avatar'}</button>
        </footer>
      </div>
    </div>
  );
}
