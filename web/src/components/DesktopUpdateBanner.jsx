import { useEffect, useState } from 'react';

const newer = (a, b) => {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

// In the desktop app: when the server has a newer desktop build. Versions from 0.2 update themselves
// (they ask); 0.1 can't, so it gets a one-time download link here.
export default function DesktopUpdateBanner() {
  const [rel, setRel] = useState(null);
  const [hidden, setHidden] = useState(false);
  const desk = typeof window !== 'undefined' ? window.dfDesktop : null;
  useEffect(() => {
    if (!desk || desk.checkForUpdates) return; // the new desktop app handles its own updates
    fetch('/desktop/latest.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && newer(j.version, desk.appVersion || '0.1.0') && setRel(j))
      .catch(() => {});
  }, [desk]);
  if (!rel || hidden) return null;
  return (
    <div className="invite-banner row" style={{ margin: '8px 16px', alignItems: 'center', gap: 12 }}>
      <span className="grow">
        <b>DominoFlow desktop {rel.version}</b> is ready. Download it once and open it; from then on the app updates itself.
      </span>
      <a className="primary-btn" href={`/desktop/${rel.file}`} download>
        Download
      </a>
      <button className="chip-btn" onClick={() => setHidden(true)}>
        Later
      </button>
    </div>
  );
}
