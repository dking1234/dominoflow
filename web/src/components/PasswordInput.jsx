import { useState } from 'react';
import { Eye, EyeOff } from './Icons.jsx';

/** A password field with an eye button to show or hide what was typed. */
export default function PasswordInput({ className = '', ...props }) {
  const [show, setShow] = useState(false);
  return (
    <div className={`pw-field ${className}`}>
      <input {...props} type={show ? 'text' : 'password'} />
      <button
        type="button"
        className="pw-eye"
        onClick={() => setShow((v) => !v)}
        title={show ? 'Hide password' : 'Show password'}
        aria-label={show ? 'Hide password' : 'Show password'}
        aria-pressed={show}
        tabIndex={-1}
      >
        {show ? <EyeOff size={17} /> : <Eye size={17} />}
      </button>
    </div>
  );
}

/** How strong a new password looks (simple rules; the server only requires 8+ characters). */
export function strength(pw = '') {
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 12) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/\d/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  if (/^(password|12345678|qwerty|dominoflow)/i.test(pw)) s = 0;
  return { score: Math.min(s, 4), label: ['Too weak', 'Weak', 'OK', 'Good', 'Strong'][Math.min(s, 4)] };
}

export function StrengthBar({ password }) {
  if (!password) return null;
  const { score, label } = strength(password);
  return (
    <div className="pw-strength" data-score={score}>
      <div className="pw-bars">{[0, 1, 2, 3].map((i) => <span key={i} className={i < score ? 'on' : ''} />)}</div>
      <span className="small muted">{label}</span>
    </div>
  );
}
