// Clients (administrator only): each client has a sign-in, a dashboard with their own data, and a connection
// key for the Tally Connector on their PC.

import { useCallback, useEffect, useState } from 'react';
import { Copy, ExternalLink, Loader2, MoreHorizontal, Plug, Plus, RefreshCw } from 'lucide-react';
import { api, timeAgo, useNow, useToast } from '../lib.js';
import { useAuth } from '../auth.jsx';
import { MenuItem, Popover, Toast } from '../components/ui.jsx';
import { Modal, ModalHeader } from '../components/SendModals.jsx';
import '../modals.css';
import '../auth.css';

/** Easy to read out and type: no 0/o or 1/i/l. */
export function newPassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const text = Array.from(crypto.getRandomValues(new Uint32Array(12)), (n) => alphabet[n % alphabet.length]).join('');
  return `${text.slice(0, 4)}-${text.slice(4, 8)}-${text.slice(8)}`;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The clipboard is only offered on https and localhost.
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0';
    (document.querySelector('.modal') ?? document.body).appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  }
}

const clientPath = (id) => `/admin/clients/${encodeURIComponent(id)}`;

export default function Clients() {
  const { openClient } = useAuth();
  const [clients, setClients] = useState(null);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null); // { type: 'add' | 'setup' | 'password' | 'edit', id, password }
  const [toast, showToast] = useToast();
  const now = useNow(5000);
  // Stays the same between refreshes: a new one would make an open dialog take the keyboard focus again.
  const close = useCallback(() => setDialog(null), []);

  const load = useCallback(
    () =>
      api('/admin/clients')
        .then((data) => {
          setClients(data.clients);
          setError('');
        })
        .catch((err) => setError(err.message)),
    [],
  );
  useEffect(() => {
    load();
    const timer = setInterval(load, 4000); // connector status changes on its own
    return () => clearInterval(timer);
  }, [load]);

  async function act(work, done) {
    try {
      await work();
      await load();
      if (done) showToast(done);
    } catch (err) {
      showToast(err.message, 'red');
    }
  }

  const setActive = (c) =>
    act(
      () => api(clientPath(c.id), { method: 'PATCH', body: { active: !c.active } }),
      c.active ? `${c.name} can no longer sign in` : `${c.name} can now sign in`,
    );

  function remove(c) {
    const question = `Remove ${c.name}?\n\nThey can no longer sign in and their Tally Connector stops working. Their data folder stays on this computer.`;
    if (window.confirm(question)) act(() => api(clientPath(c.id), { method: 'DELETE' }), `${c.name} was removed`);
  }

  const chosen = clients?.find((c) => c.id === dialog?.id);

  return (
    <div className="page clients-page">
      <header className="page-head">
        <div>
          <h1>Clients</h1>
          <p className="muted">Each client has their own sign-in, their own data and their own Tally Connector key.</p>
        </div>
        <button type="button" className="primary-btn" onClick={() => setDialog({ type: 'add' })}>
          <Plus size={14} /> Add client
        </button>
      </header>

      {error && <p className="form-error">{error}</p>}

      <div className="table-card">
        {!clients ? (
          <div className="muted-row center">
            <Loader2 size={14} className="spin" /> Loading clients…
          </div>
        ) : !clients.length ? (
          <div className="clients-empty">
            <strong>No clients yet</strong>
            <p>Add a client to get their connection key. You can switch their sign-in on whenever you are ready.</p>
          </div>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Client</th>
                  <th>Username</th>
                  <th>Sign-in</th>
                  <th>Tally Connector</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {clients.map((c) => (
                  <tr key={c.id}>
                    <td className="strong">
                      {c.name}
                      {c.status.company && <small>{c.status.company}</small>}
                    </td>
                    <td className="mono">{c.username}</td>
                    <td>
                      <button type="button" role="switch" aria-checked={c.active} aria-label={`Sign-in for ${c.name}`} className="cl-switch" onClick={() => setActive(c)}>
                        <i /> {c.active ? 'On' : 'Off'}
                      </button>
                      <small>{c.lastLoginAt ? `Signed in ${timeAgo(c.lastLoginAt, now)}` : 'Never signed in'}</small>
                    </td>
                    <td>
                      <ConnectorState status={c.status} now={now} />
                    </td>
                    <td>
                      <div className="cl-actions">
                        <button type="button" className="btn-cancel" onClick={() => openClient(c.id)}>
                          <ExternalLink size={13} /> Open
                        </button>
                        <button type="button" className="btn-cancel" onClick={() => setDialog({ type: 'setup', id: c.id })}>
                          <Plug size={13} /> Connector setup
                        </button>
                        <Popover
                          trigger={({ toggle, open }) => (
                            <button type="button" className="btn-cancel cl-more" onClick={toggle} aria-expanded={open} aria-label={`More for ${c.name}`}>
                              <MoreHorizontal size={15} />
                            </button>
                          )}
                        >
                          {(done) => (
                            <>
                              <MenuItem onClick={() => { done(); setDialog({ type: 'edit', id: c.id }); }}>Edit name or username</MenuItem>
                              <MenuItem onClick={() => { done(); setDialog({ type: 'password', id: c.id }); }}>Reset password</MenuItem>
                              <MenuItem onClick={() => { done(); remove(c); }}>Remove client</MenuItem>
                            </>
                          )}
                        </Popover>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {dialog?.type === 'add' && (
        <AddClient
          onClose={close}
          onAdded={(client, password) => {
            load();
            setDialog({ type: 'setup', id: client.id, password });
          }}
        />
      )}
      {dialog?.type === 'setup' && chosen && (
        <ConnectorSetup
          client={chosen}
          password={dialog.password}
          onClose={close}
          onNewKey={() => act(() => api(`${clientPath(chosen.id)}/new-key`, { method: 'POST' }), 'New key made. The old one no longer works')}
          showToast={showToast}
        />
      )}
      {dialog?.type === 'password' && chosen && <ResetPassword client={chosen} onClose={close} onSaved={load} showToast={showToast} />}
      {dialog?.type === 'edit' && chosen && (
        <EditClient
          client={chosen}
          onClose={close}
          onSaved={() => {
            load();
            close();
          }}
        />
      )}
      <Toast toast={toast} />
    </div>
  );
}

function ConnectorState({ status, now }) {
  let tone = 'off';
  let text = 'Not connected yet';
  let detail = 'Waiting for the connector on their PC';
  if (!status.ready) {
    tone = 'wait';
    text = 'Starting…';
    detail = '';
  } else if (status.connectorOnline) {
    tone = status.tallyConnected ? 'on' : 'wait';
    text = status.tallyConnected ? 'Connected' : 'Connected, waiting for TallyPrime';
    detail = [status.pcName, status.lastSyncAt ? `synced ${timeAgo(status.lastSyncAt, now)}` : ''].filter(Boolean).join(' · ');
  } else if (status.lastSyncAt) {
    text = 'Offline';
    detail = `Last sync ${timeAgo(status.lastSyncAt, now)}`;
  }
  return (
    <>
      <span className={`cl-state ${tone}`}>
        <i /> {text}
      </span>
      {detail && <small>{detail}</small>}
    </>
  );
}

function Field({ label, hint, children }) {
  return (
    <label className="auth-field">
      <span>{label}</span>
      {children}
      {hint && <em>{hint}</em>}
    </label>
  );
}

/** A value to hand to the client, with a button that copies it. */
function CopyRow({ label, value, showToast }) {
  return (
    <div className="cl-copy">
      <span>{label}</span>
      <code>{value}</code>
      <button type="button" aria-label={`Copy ${label.toLowerCase()}`} onClick={async () => showToast((await copyText(value)) ? `${label} copied` : 'Select the text and copy it', 'green')}>
        <Copy size={13} />
      </button>
    </div>
  );
}

/** Runs a form's save, keeping its busy state and error. */
function useSave(work) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, submit };
}

function FormActions({ busy, error, onClose, label }) {
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="cl-dialog-actions">
        <button type="button" className="btn-cancel" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy && <Loader2 size={13} className="spin" />} {label}
        </button>
      </div>
    </>
  );
}

function PasswordField({ value, onChange }) {
  return (
    <Field label="Password" hint="They are asked to choose their own at the first sign-in.">
      <span className="auth-secret">
        <input value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck="false" required />
        <button type="button" onClick={() => onChange(newPassword())} aria-label="Make another password" title="Make another password">
          <RefreshCw size={14} />
        </button>
      </span>
    </Field>
  );
}

function AddClient({ onClose, onAdded }) {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState(newPassword);
  const [active, setActive] = useState(false);
  const { busy, error, submit } = useSave(async () => {
    onAdded(await api('/admin/clients', { method: 'POST', body: { name, username, password, active } }), password);
  });
  return (
    <Modal onClose={onClose} labelledBy="add-client-title" className="auth-modal">
      <ModalHeader id="add-client-title" title="Add client" subtitle="A sign-in and an empty dashboard of their own" onClose={onClose} />
      <form onSubmit={submit}>
        <Field label="Business name">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" autoFocus required />
        </Field>
        <Field label="Username" hint="Letters and numbers, or their email address.">
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck="false" required />
        </Field>
        <PasswordField value={password} onChange={setPassword} />
        <label className="cl-check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          <span>
            Let this client sign in now
            <em>Leave it off to prepare the account and switch it on later.</em>
          </span>
        </label>
        <FormActions busy={busy} error={error} onClose={onClose} label="Add client" />
      </form>
    </Modal>
  );
}

function EditClient({ client, onClose, onSaved }) {
  const [name, setName] = useState(client.name);
  const [username, setUsername] = useState(client.username);
  const { busy, error, submit } = useSave(async () => {
    await api(clientPath(client.id), { method: 'PATCH', body: { name, username } });
    onSaved();
  });
  return (
    <Modal onClose={onClose} labelledBy="edit-client-title" className="auth-modal">
      <ModalHeader id="edit-client-title" title="Edit client" subtitle={client.name} onClose={onClose} />
      <form onSubmit={submit}>
        <Field label="Business name">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus required />
        </Field>
        <Field label="Username">
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" spellCheck="false" required />
        </Field>
        <FormActions busy={busy} error={error} onClose={onClose} label="Save" />
      </form>
    </Modal>
  );
}

function ResetPassword({ client, onClose, onSaved, showToast }) {
  const [password, setPassword] = useState(newPassword);
  const [saved, setSaved] = useState(false);
  const { busy, error, submit } = useSave(async () => {
    await api(clientPath(client.id), { method: 'PATCH', body: { password } });
    setSaved(true);
    onSaved();
  });
  return (
    <Modal onClose={onClose} labelledBy="reset-title" className="auth-modal">
      <ModalHeader id="reset-title" title="Reset password" subtitle={client.name} onClose={onClose} />
      {saved ? (
        <>
          <p className="cl-note">Give them this password now. It is not shown again. They were signed out everywhere.</p>
          <CopyRow label="Username" value={client.username} showToast={showToast} />
          <CopyRow label="Password" value={password} showToast={showToast} />
          <div className="cl-dialog-actions">
            <button type="button" className="btn-primary" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={submit}>
          <PasswordField value={password} onChange={setPassword} />
          <FormActions busy={busy} error={error} onClose={onClose} label="Set password" />
        </form>
      )}
    </Modal>
  );
}

function ConnectorSetup({ client, password, onClose, onNewKey, showToast }) {
  const address = window.location.origin;
  const onlyThisPc = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  return (
    <Modal onClose={onClose} labelledBy="setup-title" className="auth-modal">
      <ModalHeader id="setup-title" title="Connector setup" subtitle={client.name} onClose={onClose} />
      <ol className="cl-steps">
        <li>Install <b>Tally Connector</b> on the client's PC, where TallyPrime runs. It is the same setup file for every client.</li>
        <li>
          In it, they sign in with <b>the same username and password as on the dashboard</b> (after choosing their own password
          on the dashboard once), and press <b>Connect</b>.
        </li>
        <li>Keep TallyPrime open with their company loaded.</li>
      </ol>
      <CopyRow label="Dashboard address" value={address} showToast={showToast} />
      <p className="cl-note">Only if they cannot sign in, the connector also accepts this connection key (<i>Use a connection key instead</i>).</p>
      <CopyRow label="Connection key" value={client.connectorKey} showToast={showToast} />
      {onlyThisPc && (
        <p className="cl-warn">
          “{window.location.hostname}” only works on this computer. A client's PC needs this computer's network address, or the
          web address where you host the dashboard.
        </p>
      )}
      {password && (
        <>
          <p className="cl-note">
            Their dashboard sign-in. The password is not shown again.
            {client.active ? '' : ' Sign-in is off until you switch it on.'}
          </p>
          <CopyRow label="Username" value={client.username} showToast={showToast} />
          <CopyRow label="Password" value={password} showToast={showToast} />
        </>
      )}
      <div className="cl-dialog-actions spread">
        <button
          type="button"
          className="link-btn"
          onClick={() => window.confirm('Make a new key? The connector on their PC stops until the new key is typed there.') && onNewKey()}
        >
          Make a new key
        </button>
        <button type="button" className="btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
