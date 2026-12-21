import { useEffect, useRef, useState } from 'react';
import { BellRing, Download, Plus, RefreshCw } from 'lucide-react';
import { navigate, triggerSync } from '../lib.js';
import { useAuth } from '../auth.jsx';

/** The floating quick-actions button shown at the bottom right of the dashboard and reports. */
export default function Fab() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const { can, access } = useAuth();
  const allowed = { remind: can('crm.collection'), receipt: can('create.receipts'), sync: can('sync.manual') };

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

  // Support access only looks: no quick actions.
  if (access.type === 'support' || (!allowed.remind && !allowed.receipt && !allowed.sync)) return null;
  return (
    <div className="fab-wrap" ref={ref}>
      {open && (
        <div className="fab-menu" role="menu">
          {allowed.remind && (
            <button type="button" role="menuitem" onClick={act(() => navigate('collection'))}>
              <BellRing size={14} /> Send a payment reminder
            </button>
          )}
          {allowed.receipt && (
            <button type="button" role="menuitem" onClick={act(() => navigate('entries/receipts'))}>
              <Download size={14} /> Record a receipt
            </button>
          )}
          {allowed.sync && (
            <button type="button" role="menuitem" onClick={act(() => triggerSync().catch(() => {}))}>
              <RefreshCw size={14} /> Sync with TallyPrime
            </button>
          )}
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
