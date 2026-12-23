// Tells the owner of a dashboard that their provider gave their account a new password, until they close it.

import { useEffect, useState } from 'react';
import { api } from '../lib.js';
import { useAuth } from '../auth.jsx';

export default function ResetNotice() {
  const { user, workspace } = useAuth();
  const owner = !workspace && (user?.role === 'admin' || user?.role === 'client');
  const [at, setAt] = useState(0);

  useEffect(() => {
    if (!owner) return;
    api('/team')
      .then((t) => setAt(t.passwordResetAt ?? 0))
      .catch(() => {});
  }, [owner]);

  if (!at) return null;
  const close = () => {
    setAt(0);
    api('/team/reset-seen', { method: 'POST' }).catch(() => {});
  };
  return (
    <div className="support-note reset-note" role="alert">
      <span>Your provider reset your password on {new Date(at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}. If you did not ask for this, contact them.</span>
      <button type="button" className="link-btn" onClick={close}>
        OK
      </button>
    </div>
  );
}
