import { useEffect, useState } from 'react';
import { api } from '../api.js';

// Signed in and opened an invite link (/?invite=TOKEN): offer to join that workspace.
export default function InviteBanner({ user, onOpened, notify }) {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('invite'));
  const [invite, setInvite] = useState(null);
  const [busy, setBusy] = useState(false);

  const clearUrl = () => window.history.replaceState(null, '', window.location.pathname);

  useEffect(() => {
    if (!token) return;
    api(`/auth/invites/${encodeURIComponent(token)}`)
      .then(setInvite)
      .catch((err) => {
        notify(err.message, 'error');
        clearUrl();
      });
  }, [token, notify]);

  if (!invite) return null;
  const forSomeoneElse = invite.email.toLowerCase() !== user.email.toLowerCase();

  const accept = async () => {
    setBusy(true);
    try {
      const out = await api(`/auth/invites/${encodeURIComponent(token)}/accept`, { method: 'POST' });
      clearUrl();
      notify(`You joined ${invite.orgName}`, 'success');
      onOpened(out);
    } catch (err) {
      notify(err.message, 'error');
      setBusy(false);
    }
  };

  return (
    <div className="invite-strip" role="status">
      <span>
        {invite.invitedBy ?? 'Someone'} invited <b>{invite.email}</b> to <b>{invite.orgName}</b> as {invite.role}
        {invite.teamName ? <> in the <b>{invite.teamName}</b> team</> : null}.
        {forSomeoneElse && <> You're signed in as {user.email}; sign in with the invited email to accept.</>}
      </span>
      <span className="row">
        {!forSomeoneElse && (
          <button className="primary-btn" onClick={accept} disabled={busy}>
            {busy ? 'Joining…' : `Join ${invite.orgName}`}
          </button>
        )}
        <button
          className="chip-btn"
          onClick={() => {
            clearUrl();
            setInvite(null);
          }}
        >
          Not now
        </button>
      </span>
    </div>
  );
}
