import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { currentSubscription, disablePush, enablePush, pushSupport } from '../push.js';
import { Close, Bell, Check } from './Icons.jsx';

const CH = [
  { key: 'email', label: 'Email' },
  { key: 'webpush', label: 'Browser' },
  { key: 'expo', label: 'Phone' },
  { key: 'whatsapp', label: 'WhatsApp' },
];

/** Where each kind of event reaches you, the devices and number to reach you on, quiet hours, digest. */
export default function NotificationSettings({ me, onClose, notify }) {
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(null);
  const [phone, setPhone] = useState('');
  const [codeSent, setCodeSent] = useState(null);
  const [code, setCode] = useState('');
  const [here, setHere] = useState(false); // this browser subscribed?
  const [log, setLog] = useState(null);
  const support = pushSupport();

  useEffect(() => {
    api('/me/notification-prefs').then(setS).catch((e) => notify(e.message, 'error'));
    currentSubscription()
      .then((sub) => setHere(Boolean(sub)))
      .catch(() => {});
  }, [notify]);
  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const run = async (key, fn, ok) => {
    setBusy(key);
    try {
      const out = await fn();
      if (out?.grid) setS(out);
      if (ok) notify(ok, 'success');
      return out;
    } catch (e) {
      notify(e.message, 'error');
      return null;
    } finally {
      setBusy(null);
    }
  };
  const save = (body) => run('save', () => api('/me/notification-prefs', { method: 'PUT', body }));
  const toggle = (event, channel) => save({ grid: { [event]: { [channel]: !s.grid[event][channel] } } });
  const test = (channel) => run(`test-${channel}`, () => api('/me/notifications/test', { method: 'POST', body: { channel } }), 'Test sent — check it arrived');

  if (!s) {
    return (
      <div className="modal-overlay" onMouseDown={onClose}>
        <div className="modal panel notif-modal" onMouseDown={(e) => e.stopPropagation()}>
          <p className="muted">Loading…</p>
        </div>
      </div>
    );
  }
  const st = s.status;
  const ready = { email: st.email.ready && Boolean(st.email.address), webpush: st.webpush.ready && st.webpush.devices.length > 0, expo: st.expo.devices.length > 0, whatsapp: st.whatsapp.ready && st.whatsapp.verified };

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal panel notif-modal" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Notification settings">
        <div className="modal-head">
          <h3>
            <Bell size={16} /> Notifications
          </h3>
          <button className="icon-btn ghost" onClick={onClose} title="Close">
            <Close size={16} />
          </button>
        </div>
        <p className="muted small">Everything shows in DominoFlow's inbox. Choose what also reaches you outside the app.</p>

        <section className="nchannels">
          <div className={`nch ${ready.email ? 'on' : ''}`}>
            <b>Email</b>
            {st.email.ready ? <span className="muted small">{st.email.address}</span> : <span className="muted small">Not set up on the server yet (SMTP).</span>}
            {st.email.ready && (
              <button className="chip-btn" onClick={() => test('email')} disabled={busy === 'test-email'}>
                Send test
              </button>
            )}
          </div>

          <div className={`nch ${ready.webpush ? 'on' : ''}`}>
            <b>Browser</b>
            {!st.webpush.ready ? (
              <span className="muted small">Not set up on the server yet (VAPID keys — the doctor prints them).</span>
            ) : !support.ok ? (
              <span className="muted small">{support.why}</span>
            ) : here ? (
              <>
                <span className="muted small">On for this browser{st.webpush.devices.length > 1 ? ` + ${st.webpush.devices.length - 1} more` : ''}</span>
                <span className="row">
                  <button className="chip-btn" onClick={() => test('webpush')} disabled={busy === 'test-webpush'}>
                    Send test
                  </button>
                  <button
                    className="chip-btn"
                    onClick={() =>
                      run('push', async () => {
                        const out = await disablePush();
                        setHere(false);
                        return out;
                      })
                    }
                  >
                    Turn off here
                  </button>
                </span>
              </>
            ) : (
              <button
                className="primary-btn"
                disabled={busy === 'push'}
                onClick={() =>
                  run(
                    'push',
                    async () => {
                      const out = await enablePush(st.webpush.publicKey);
                      setHere(true);
                      return out;
                    },
                    'Browser notifications on',
                  )
                }
              >
                Turn on in this browser
              </button>
            )}
          </div>

          <div className={`nch ${ready.whatsapp ? 'on' : ''}`}>
            <b>WhatsApp</b>
            {!st.whatsapp.ready ? (
              <span className="muted small">Not set up on the server yet (see server/WHATSAPP.md).</span>
            ) : st.whatsapp.verified && !codeSent ? (
              <>
                <span className="muted small">
                  <Check size={12} /> {st.whatsapp.number}
                </span>
                <span className="row">
                  <button className="chip-btn" onClick={() => test('whatsapp')} disabled={busy === 'test-whatsapp'}>
                    Send test
                  </button>
                  <button className="chip-btn" onClick={() => run('wa', () => api('/me/contacts/whatsapp', { method: 'DELETE' }))}>
                    Remove
                  </button>
                </span>
              </>
            ) : codeSent ? (
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  run('wa', async () => {
                    const out = await api('/me/contacts/whatsapp/verify', { method: 'POST', body: { code } });
                    setCodeSent(null);
                    setCode('');
                    return out;
                  }, 'WhatsApp number confirmed');
                }}
              >
                <input className="code-input" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="6-digit code" inputMode="numeric" autoFocus />
                <button className="primary-btn" disabled={code.length !== 6 || busy === 'wa'}>
                  Confirm
                </button>
                <span className="muted small">Sent to {codeSent}</span>
              </form>
            ) : (
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  run('wa', async () => {
                    const out = await api('/me/contacts/whatsapp', { method: 'POST', body: { phone } });
                    setCodeSent(out.number);
                    return null;
                  });
                }}
              >
                <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+255 712 345 678" inputMode="tel" />
                <button className="primary-btn" disabled={phone.trim().length < 8 || busy === 'wa'}>
                  Send code
                </button>
              </form>
            )}
          </div>

          <div className={`nch ${ready.expo ? 'on' : ''}`}>
            <b>Phone</b>
            {st.expo.devices.length ? (
              <>
                <span className="muted small">{st.expo.devices.map((d) => d.label || 'Phone').join(', ')}</span>
                <button className="chip-btn" onClick={() => test('expo')} disabled={busy === 'test-expo'}>
                  Send test
                </button>
              </>
            ) : (
              <span className="muted small">Turn it on in the DominoFlow phone app → Me.</span>
            )}
          </div>
        </section>

        <div className="ngrid-wrap">
          <table className="ngrid">
            <thead>
              <tr>
                <th>Event</th>
                {CH.map((c) => (
                  <th key={c.key} className={ready[c.key] ? '' : 'off'} title={ready[c.key] ? '' : 'Not connected yet'}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.events.map((ev) => (
                <tr key={ev.key}>
                  <td>
                    {ev.label}
                    {ev.urgent && <span className="muted small"> · ignores quiet hours</span>}
                  </td>
                  {CH.map((c) => (
                    <td key={c.key}>
                      <input
                        type="checkbox"
                        checked={s.grid[ev.key][c.key]}
                        onChange={() => toggle(ev.key, c.key)}
                        disabled={busy === 'save'}
                        aria-label={`${ev.label} by ${c.label}`}
                        className={ready[c.key] ? '' : 'dim'}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="nrow">
          <label className="nswitch">
            <input type="checkbox" checked={s.quiet.enabled} onChange={() => save({ quiet: { enabled: !s.quiet.enabled } })} />
            Quiet hours
          </label>
          <input type="time" value={s.quiet.start} disabled={!s.quiet.enabled} onChange={(e) => e.target.value && save({ quiet: { start: e.target.value } })} />
          <span className="muted">to</span>
          <input type="time" value={s.quiet.end} disabled={!s.quiet.enabled} onChange={(e) => e.target.value && save({ quiet: { end: e.target.value } })} />
          <span className="muted small">Non-urgent messages wait until morning.</span>
        </div>
        <div className="nrow">
          <span>Morning digest at {s.digest.time}:</span>
          <label className="nswitch">
            <input type="checkbox" checked={s.digest.email} onChange={() => save({ digest: { email: !s.digest.email } })} />
            Email
          </label>
          <label className="nswitch">
            <input type="checkbox" checked={s.digest.whatsapp} onChange={() => save({ digest: { whatsapp: !s.digest.whatsapp } })} disabled={!ready.whatsapp} />
            WhatsApp
          </label>
        </div>

        {me.role === 'admin' && (
          <details
            className="nlog"
            onToggle={(e) =>
              e.currentTarget.open &&
              !log &&
              api('/admin/deliveries')
                .then(setLog)
                .catch((err) => notify(err.message, 'error'))
            }
          >
            <summary>Delivery log (admins)</summary>
            {!log ? (
              <p className="muted small">Loading…</p>
            ) : (
              <>
                <p className="muted small">
                  Background jobs: {log.jobs.mode === 'redis' ? 'Redis queue' : 'in-process'}
                  {log.queue ? ` · waiting ${log.queue.waiting + log.queue.delayed}, failed ${log.queue.failed}` : ''}
                </p>
                {log.deliveries.length === 0 ? (
                  <p className="muted small">Nothing sent yet.</p>
                ) : (
                  <table className="ngrid small">
                    <tbody>
                      {log.deliveries.map((d) => (
                        <tr key={d.id}>
                          <td>{new Date(d.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                          <td>{d.name}</td>
                          <td>{d.channel}</td>
                          <td className={d.status === 'failed' ? 'overdue' : d.status === 'sent' ? '' : 'muted'}>{d.status}</td>
                          <td className="muted">{d.detail ?? ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </details>
        )}
      </div>
    </div>
  );
}
