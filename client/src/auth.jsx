// Sign-in. The dashboard is only put on screen for a signed-in account, so nothing is fetched before that.
// A refresh keeps the sign-in. It lasts until the browser is closed, or for days when "Keep me signed in on this device"
// is ticked (the server decides how long). Signing out, or changing which client is shown, reloads the page: nothing
// from before stays in memory.

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { api, REPLACED_EVENT, setSignedInAs, setWorkspaceId, SIGNED_OUT_EVENT } from './lib.js';
import { Modal, ModalHeader } from './components/SendModals.jsx';
import './modals.css';
import './auth.css';

const AuthContext = createContext({ authEnabled: false, user: null, workspace: null, access: { full: true }, can: () => true });
/**
 * { authEnabled, user: { name, username, role, access, canManageUsers, canManageClients }, workspace: the client being
 * looked at, access, can(feature), signOut, ... }. `can` is for showing and hiding; the server is what enforces it.
 */
export const useAuth = () => useContext(AuthContext);

function reloadAtStart() {
  window.location.hash = '';
  window.location.reload();
}

function signOut() {
  api('/auth/logout', { method: 'POST' })
    .catch(() => {})
    .finally(() => {
      setWorkspaceId('');
      reloadAtStart();
    });
}

/** Shows a client's dashboard in this tab (administrator only); '' goes back to the dashboard's own. */
function openClient(id) {
  setWorkspaceId(id);
  reloadAtStart();
}

export default function AuthGate({ children }) {
  const [me, setMe] = useState(null);
  const [unreachable, setUnreachable] = useState(false);
  const [replaced, setReplaced] = useState(false);
  const [changing, setChanging] = useState(false);
  const closeChanging = useCallback(() => setChanging(false), []);
  // What the signed-in person may do, asked once they are in (null until then).
  const [access, setAccess] = useState(null);
  const [accessError, setAccessError] = useState('');

  const load = useCallback(() => {
    setUnreachable(false);
    api('/auth/me')
      .then((answer) => {
        // The client chosen in this tab is only kept while the server still accepts it.
        if (!answer.workspace) setWorkspaceId('');
        setMe(answer);
      })
      .catch(() => setUnreachable(true));
  }, []);
  useEffect(load, [load]);

  const loadAccess = useCallback(() => {
    setAccessError('');
    api('/access/me')
      .then((a) => setAccess({ ...a, can: new Set(a.can) }))
      .catch((err) => setAccessError(err.message));
  }, []);
  const ready = Boolean(me && (!me.authEnabled || (me.user && !me.user.mustChangePassword)));
  useEffect(() => {
    if (ready) loadAccess();
  }, [ready, loadAccess]);
  // The super admin's access changes when the owner switches support access on or off, or it runs out.
  const provider = me?.user?.role === 'superadmin';
  useEffect(() => {
    if (!ready || !provider) return undefined;
    const timer = setInterval(loadAccess, 20_000);
    return () => clearInterval(timer);
  }, [ready, provider, loadAccess]);

  // A session that ran out, was switched off or whose client was removed: start again from the sign-in.
  const signedIn = Boolean(me?.user);
  useEffect(() => {
    if (!signedIn) return undefined;
    const restart = () => window.location.reload();
    window.addEventListener(SIGNED_OUT_EVENT, restart);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, restart);
  }, [signedIn]);

  // Set while rendering, so it is in place before any screen below asks for data.
  setSignedInAs(me?.user?.username ?? '');

  useEffect(() => {
    const stop = () => setReplaced(true);
    window.addEventListener(REPLACED_EVENT, stop);
    return () => window.removeEventListener(REPLACED_EVENT, stop);
  }, []);

  // No automatic reload here: the browser's sign-in is now the other account's, and the person should see that first.
  if (replaced) {
    return (
      <AuthShell title="Another account signed in" lead="Another account signed in on this browser, and a browser holds only one sign-in at a time. To use both together, open one of them in a private window or another browser.">
        <button type="button" className="btn-primary auth-submit" onClick={() => window.location.reload()}>
          Continue with the account that signed in
        </button>
      </AuthShell>
    );
  }

  if (!me) {
    return (
      <AuthShell>
        {unreachable ? (
          <>
            <p className="auth-lead">The dashboard is not answering.</p>
            <button type="button" className="btn-primary auth-submit" onClick={load}>
              Try again
            </button>
          </>
        ) : (
          <p className="auth-lead">
            <Loader2 size={15} className="spin" /> Loading…
          </p>
        )}
      </AuthShell>
    );
  }
  if (me.authEnabled && !me.user) return <Login onSignedIn={setMe} />;
  if (me.user?.mustChangePassword) {
    return (
      <AuthShell title="Choose your password" lead={`${me.user.name}, choose a password of your own before you continue.`}>
        <PasswordForm user={me.user} onDone={setMe} />
        <button type="button" className="link-btn auth-alt" onClick={signOut}>
          Sign out
        </button>
      </AuthShell>
    );
  }

  if (!access) {
    return (
      <AuthShell>
        {accessError ? (
          <>
            <p className="auth-lead">{accessError}</p>
            <button type="button" className="btn-primary auth-submit" onClick={loadAccess}>
              Try again
            </button>
          </>
        ) : (
          <p className="auth-lead">
            <Loader2 size={15} className="spin" /> Loading…
          </p>
        )}
      </AuthShell>
    );
  }

  const can = (feature) => access.full || access.can.has(feature);
  return (
    <AuthContext.Provider value={{ ...me, access, can, signOut, openClient, changePassword: () => setChanging(true) }}>
      {children}
      {changing && (
        <Modal onClose={closeChanging} labelledBy="password-title" className="auth-modal">
          <ModalHeader id="password-title" title="Change password" subtitle={`Signed in as ${me.user.username}`} onClose={closeChanging} />
          <PasswordForm user={me.user} onDone={closeChanging} />
        </Modal>
      )}
    </AuthContext.Provider>
  );
}

function AuthShell({ title, lead, children }) {
  return (
    <main className="auth-page">
      <aside className="auth-side" aria-hidden="true">
        <p>Know what you are owed, what you owe, and what is in the bank.</p>
        <svg viewBox="0 0 600 260" preserveAspectRatio="none">
          <path className="far" d="M0 190C70 180 110 120 180 135S300 170 370 100S520 60 600 20V260H0Z" />
          <path className="near" d="M0 225C80 215 130 175 210 185S340 215 410 150S530 120 600 85V260H0Z" />
          <path className="line" d="M0 225C80 215 130 175 210 185S340 215 410 150S530 120 600 85" />
        </svg>
      </aside>
      <section className="auth-card">
        <div className="auth-brand">
          <img src="/favicon.svg" alt="" width="34" height="34" />
          <span>Tally Dashboard</span>
        </div>
        {title && <h1>{title}</h1>}
        {lead && <p className="auth-lead">{lead}</p>}
        {children}
      </section>
    </main>
  );
}

function PasswordInput({ label, value, onChange, autoComplete, autoFocus }) {
  const [shown, setShown] = useState(false);
  return (
    <label className="auth-field">
      <span>{label}</span>
      <span className="auth-secret">
        <input
          type={shown ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          required
        />
        <button type="button" onClick={() => setShown(!shown)} aria-label={shown ? 'Hide password' : 'Show password'}>
          {shown ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
      </span>
    </label>
  );
}

function Login({ onSignedIn }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSignedIn(await api('/auth/login', { method: 'POST', body: { username, password, remember } }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Sign in" lead="Use the username or email and the password you were given.">
      <form onSubmit={submit}>
        <label className="auth-field">
          <span>Username or email</span>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck="false"
            autoFocus
            required
          />
        </label>
        <PasswordInput label="Password" value={password} onChange={setPassword} autoComplete="current-password" />
        <label className="auth-remember">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>Keep me signed in on this device</span>
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn-primary auth-submit" disabled={busy}>
          {busy && <Loader2 size={14} className="spin" />} Sign in
        </button>
      </form>
    </AuthShell>
  );
}

function PasswordForm({ user, onDone }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    if (next.length < 8) return setError('A password is at least 8 characters.');
    if (next !== again) return setError('The two new passwords are not the same.');
    setBusy(true);
    setError('');
    try {
      onDone(await api('/auth/password', { method: 'POST', body: { current, next } }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      {/* Lets a password manager save the new password against the right account. */}
      <input type="text" autoComplete="username" value={user.username} readOnly hidden />
      <PasswordInput label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" autoFocus />
      <PasswordInput label="New password" value={next} onChange={setNext} autoComplete="new-password" />
      <PasswordInput label="New password again" value={again} onChange={setAgain} autoComplete="new-password" />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn-primary auth-submit" disabled={busy}>
        {busy && <Loader2 size={14} className="spin" />} Save password
      </button>
    </form>
  );
}
