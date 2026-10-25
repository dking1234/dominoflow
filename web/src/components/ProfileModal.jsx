import { useRef, useState } from 'react';
import { api, auth, ApiError } from '../api.js';
import Avatar from './Avatar.jsx';
import { Close, Shield } from './Icons.jsx';
import SecurityModal from './SecurityModal.jsx';

/** Square-crop and shrink a picked photo to 256×256 JPEG in the browser (small upload, no camera metadata). */
async function squarePhoto(file) {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
  bitmap.close?.();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('could not read that image'))), 'image/jpeg', 0.88));
}

// Your profile: photo and name (shown on every domino you own or are assigned to).
export default function ProfileModal({ user, onClose, onSaved, notify, onNotifications }) {
  const [name, setName] = useState(user.name);
  const [avatar, setAvatar] = useState(user.avatar);
  const [busy, setBusy] = useState(false);
  const [security, setSecurity] = useState(false);
  const input = useRef(null);

  const upload = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const blob = await squarePhoto(file);
      const res = await fetch('/api/v1/me/avatar', {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream', authorization: `Bearer ${auth.token}` },
        body: blob,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(res.status, data ?? { message: 'Upload failed' });
      setAvatar(data.avatar);
      onSaved({ avatar: data.avatar });
      notify('Photo updated', 'success');
    } catch (err) {
      notify(err.message || 'Could not use that image', 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api('/me/avatar', { method: 'DELETE' });
      setAvatar(null);
      onSaved({ avatar: null });
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const save = async (e) => {
    e.preventDefault();
    if (!name.trim() || name.trim() === user.name) return onClose();
    setBusy(true);
    try {
      const r = await api('/auth/me', { method: 'PATCH', body: { name: name.trim() } });
      onSaved({ name: r.user.name });
      notify('Profile saved', 'success');
      onClose();
    } catch (err) {
      notify(err.message, 'error');
      setBusy(false);
    }
  };

  if (security) return <SecurityModal user={user} onClose={() => setSecurity(false)} onSaved={onSaved} notify={notify} />;

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <form className="modal panel stack profile" onMouseDown={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="modal-head">
          <h3>Your profile</h3>
          <button type="button" className="icon-btn ghost" onClick={onClose} title="Close">
            <Close size={16} />
          </button>
        </div>
        <div className="profile-photo">
          <Avatar name={name || user.name} src={avatar} size={88} />
          <div className="stack">
            <div className="row">
              <button type="button" className="primary-btn" onClick={() => input.current?.click()} disabled={busy}>
                {avatar ? 'Change photo' : 'Upload photo'}
              </button>
              {avatar && (
                <button type="button" className="chip-btn" onClick={remove} disabled={busy}>
                  Remove
                </button>
              )}
            </div>
            <span className="muted small">Shown on every domino you own or are assigned to. Cropped to a square.</span>
          </div>
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            onChange={(e) => {
              upload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
        </label>
        <p className="muted small">{user.email}</p>
        <button type="button" className="chip-btn" style={{ alignSelf: 'flex-start' }} onClick={() => setSecurity(true)}>
          <Shield size={14} /> Password &amp; security{user.otpEnabled ? ' · codes on' : ''}
        </button>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {onNotifications && (
            <button type="button" className="chip-btn" style={{ marginRight: 'auto' }} onClick={onNotifications}>
              Notifications…
            </button>
          )}
          <button type="button" className="chip-btn" onClick={onClose}>
            Close
          </button>
          <button className="primary-btn" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
