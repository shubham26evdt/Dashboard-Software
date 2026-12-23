// What the super admin sees without support access: whether the product works, the user slots and the admin's
// sign-in. None of the business's figures, customers or staff.

import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api, timeAgo, useNow, useToast } from '../lib.js';
import { Toast } from '../components/ui.jsx';
import { EditUser, Slots } from './Team.jsx';

export default function ProviderHome({ status }) {
  const [team, setTeam] = useState(null);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null);
  const [toast, showToast] = useToast();
  const now = useNow(1000);
  const close = useCallback(() => setDialog(null), []);
  const load = useCallback(
    () =>
      api('/team')
        .then((t) => {
          setTeam(t);
          setError('');
        })
        .catch((err) => setError(err.message)),
    [],
  );

  useEffect(() => {
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  async function act(work, done) {
    try {
      await work();
      await load();
      if (done) showToast(done);
      return true;
    } catch (err) {
      showToast(err.message, 'red');
      return false;
    }
  }

  const admin = team?.users.find((u) => u.role === 'admin' || u.role === 'client');

  return (
    <div className="page team-page">
      {error && <p className="form-error">{error}</p>}
      <div className="provider-grid">
        <section className="team-card">
          <h2>TallyPrime</h2>
          <p>
            <b>{status?.connected ? 'Connected' : 'Not connected'}</b>
            {status?.company ? ` · ${status.company}` : ''}
          </p>
          <p>Last sync: {status?.lastSyncAt ? timeAgo(status.lastSyncAt, now) : 'never'}</p>
          {status?.lastError && <p>Last error: {status.lastError}</p>}
          <p>Entries waiting to reach Tally: {status?.outbox?.waiting ?? 0}, refused: {status?.outbox?.failed ?? 0}</p>
          <p>App version: {status?.version ?? '—'}</p>
        </section>

        {team ? (
          <>
            <section className="team-card">
              <h2>User slots</h2>
              <p>
                <b>{team.slots.used}</b> of <b>{team.slots.limit ?? 'unlimited'}</b> used
              </p>
              <button type="button" className="team-btn" onClick={() => setDialog('slots')}>
                Change slots
              </button>
            </section>

            <section className="team-card">
              <h2>Admin sign-in</h2>
              <p>
                Username: <b>{admin?.email}</b>
              </p>
              <p>{admin?.status === 'Pending' ? 'Has not chosen a password yet' : 'Password chosen'}</p>
              {admin && (
                <button type="button" className="team-btn" onClick={() => setDialog('reset')}>
                  Reset password
                </button>
              )}
            </section>

            <section className="team-card">
              <h2>Support access</h2>
              <p>
                <b>Off.</b> Their figures and customers are private. When you help them, ask the admin to switch on “Allow support access” under Users.
              </p>
            </section>
          </>
        ) : (
          !error && (
            <div className="loading-card">
              <Loader2 className="spin" size={16} /> Loading…
            </div>
          )
        )}
      </div>

      {dialog === 'slots' && team && <Slots team={team} onClose={close} act={act} />}
      {dialog === 'reset' && admin && <EditUser user={admin} onClose={close} act={act} />}
      <Toast toast={toast} />
    </div>
  );
}
