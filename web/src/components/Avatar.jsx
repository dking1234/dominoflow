import { useState } from 'react';

// Profile photo when there is one, otherwise deterministic initials — no image assets needed.
const COLORS = ['#4f8cff', '#b6f03c', '#c084fc', '#f2b33d', '#34c37a', '#ef7d7d', '#38bdf8', '#fb923c'];

function hash(str = '') {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function initials(name = '?') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase();
}

export default function Avatar({ name, src, size = 26, title }) {
  const [broken, setBroken] = useState(false);
  const color = COLORS[hash(name) % COLORS.length];
  if (src && !broken) {
    return (
      <img
        className="avatar photo"
        src={src}
        alt=""
        title={title ?? name}
        width={size}
        height={size}
        style={{ width: size, height: size }}
        onError={() => setBroken(true)}
        loading="lazy"
      />
    );
  }
  return (
    <span
      className="avatar"
      title={title ?? name}
      style={{ width: size, height: size, background: `${color}22`, color, borderColor: `${color}55`, fontSize: size * 0.4 }}
    >
      {initials(name)}
    </span>
  );
}
