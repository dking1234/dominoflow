import { PRIORITIES } from '../priority.js';

/** Four buttons: Urgent · High · Normal · Low. */
export default function PriorityPicker({ value = 'normal', onChange, disabled = false }) {
  return (
    <div className="prio-pick" role="radiogroup" aria-label="Priority">
      {PRIORITIES.map((p) => (
        <button
          key={p.key}
          type="button"
          role="radio"
          aria-checked={value === p.key}
          className={`p-${p.key} ${value === p.key ? 'on' : ''}`}
          title={p.hint}
          disabled={disabled}
          onClick={() => onChange(p.key)}
        >
          <span className={`prio-dot p-${p.key}`} />
          {p.label}
        </button>
      ))}
    </div>
  );
}
