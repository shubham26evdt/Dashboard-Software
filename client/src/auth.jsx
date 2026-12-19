// Sign-in. The dashboard is only put on screen for a signed-in account, so nothing is fetched before that.
// Signing out, or changing which client is shown, reloads the page: nothing from before stays in memory.

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { api, setWorkspaceId, SIGNED_OUT_EVENT } from './lib.js';
import { Modal, ModalHeader } from './components/SendModals.jsx';
import './modals.css';
import './auth.css';

const AuthContext = createContext({ authEnabled: false, user: null, workspace: null });
/** { authEnabled, user: { name, username, role }, workspace: the client the administrator is looking at, signOut, ... } */
export const useAuth = () => useContext(AuthContext);

/**
 * A refresh, or a page opened afresh, asks for the sign-in again: the sign-in is ended before the page loads. The one
 * exception is the reload the dashboard makes itself when the administrator switches to a client's dashboard (openClient).
 * It is read once, when the page loads, because React runs effects twice in development.
 */
const KEEP_KEY = 'td-keep-signed-in';
let keepThisLoad = sessionStorage.getItem(KEEP_KEY) === '1';
sessionStorage.removeItem(KEEP_KEY);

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
  sessionStorage.setItem(KEEP_KEY, '1');
  reloadAtStart();
}

export default function AuthGate({ children }) {
  const [me, setMe] = useState(null);
  const [unreachable, setUnreachable] = useState(false);
  const [changing, setChanging] = useState(false);
  const closeChanging = useCallback(() => setChanging(false), []);

  const load = useCallback(() => {
    setUnreachable(false);
    const start = keepThisLoad
      ? Promise.resolve()
      : api('/auth/logout', { method: 'POST' })
          .catch(() => {})
          .then(() => setWorkspaceId(''));
    start
      .then(() => api('/auth/me'))
      .then((answer) => {
        keepThisLoad = false;
        if (!answer.workspace) setWorkspaceId('');
        setMe(answer);
      })
      .catch(() => setUnreachable(true));
  }, []);
  useEffect(load, [load]);

  // A session that ran out, was switched off or whose client was removed: start again from the sign-in.
  const signedIn = Boolean(me?.user);
  useEffect(() => {
    if (!signedIn) return undefined;
    const restart = () => window.location.reload();
    window.addEventListener(SIGNED_OUT_EVENT, restart);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, restart);
  }, [signedIn]);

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

  return (
    <AuthContext.Provider value={{ ...me, signOut, openClient, changePassword: () => setChanging(true) }}>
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSignedIn(await api('/auth/login', { method: 'POST', body: { username, password } }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Sign in" lead="Use the username and password you were given.">
      <form onSubmit={submit}>
        <label className="auth-field">
          <span>Username</span>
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
