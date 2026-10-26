import { useState } from 'react';

const key = (text) => `df.announcement.hidden.${text}`;

/** The super admin's announcement (System settings → Server), for everyone; hide it once read. */
export default function AnnouncementBar({ text }) {
  const [hidden, setHidden] = useState(() => {
    try {
      return Boolean(text && localStorage.getItem(key(text)));
    } catch {
      return false;
    }
  });
  if (!text || hidden) return null;
  return (
    <div className="announce-bar" role="status">
      <span>📣 {text}</span>
      <button
        className="chip-btn"
        onClick={() => {
          try {
            localStorage.setItem(key(text), '1');
          } catch {
            /* storage unavailable */
          }
          setHidden(true);
        }}
      >
        Got it
      </button>
    </div>
  );
}
