import { useEffect, useRef, useState } from 'react';

// When the server starts handing out a newer build of the app (after a restart), offer a reload,
// so open browsers and desktop apps don't stay on old screens.
export default function UpdateBar() {
  const first = useRef(null);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let stop = false;
    const check = async () => {
      try {
        const h = await fetch('/health', { cache: 'no-store', headers: { accept: 'application/json' } }).then((r) => r.json());
        if (!h.webBuild || stop) return;
        if (first.current === null) first.current = h.webBuild;
        else if (h.webBuild !== first.current) setStale(true);
      } catch {
        /* server restarting or dev mode */
      }
    };
    check();
    const t = setInterval(check, 60_000);
    const onFocus = () => check();
    window.addEventListener('focus', onFocus);
    window.addEventListener('df:reconnected', onFocus);
    return () => {
      stop = true;
      clearInterval(t);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('df:reconnected', onFocus);
    };
  }, []);
  if (!stale) return null;
  return (
    <div className="update-bar" role="status">
      <span>DominoFlow was updated.</span>
      <button className="primary-btn" onClick={() => window.location.reload()}>
        Reload
      </button>
      <button className="chip-btn" onClick={() => setStale(false)}>
        Later
      </button>
    </div>
  );
}
