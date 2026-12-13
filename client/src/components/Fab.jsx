import { useEffect, useRef, useState } from 'react';
import { BellRing, Download, Plus, RefreshCw } from 'lucide-react';
import { navigate, triggerSync } from '../lib.js';

/** The floating quick-actions button shown at the bottom right of the dashboard and reports. */
export default function Fab() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => !ref.current?.contains(e.target) && setOpen(false);
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  const act = (fn) => () => {
    setOpen(false);
    fn();
  };

  return (
    <div className="fab-wrap" ref={ref}>
      {open && (
        <div className="fab-menu" role="menu">
          <button type="button" role="menuitem" onClick={act(() => navigate('collection'))}>
            <BellRing size={14} /> Send a payment reminder
          </button>
          <button type="button" role="menuitem" onClick={act(() => navigate('entries/receipts'))}>
            <Download size={14} /> Record a receipt
          </button>
          <button type="button" role="menuitem" onClick={act(() => triggerSync().catch(() => {}))}>
            <RefreshCw size={14} /> Sync with TallyPrime
          </button>
        </div>
      )}
      <button
        type="button"
        className={`fab${open ? ' open' : ''}`}
        aria-label="Quick actions"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Plus size={25} strokeWidth={2.4} />
      </button>
    </div>
  );
}
