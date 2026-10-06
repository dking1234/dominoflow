import CreateForm from './CreateForm.jsx';
import { Close } from './Icons.jsx';

export default function CreateModal({ open, onClose, ...formProps }) {
  if (!open) return null;
  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn ghost modal-close" onClick={onClose} title="Close">
          <Close size={16} />
        </button>
        <CreateForm {...formProps} />
      </div>
    </div>
  );
}
