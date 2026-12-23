// Users and permissions (for the admin and the super admin). "Users": who can sign in, which Tally groups of
// customers each one looks after, and the admin's own customer groups. "Users Permission": what each access type
// may do.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Loader2, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { api, useToast } from '../lib.js';
import { useAuth } from '../auth.jsx';
import { Pagination, Toast } from '../components/ui.jsx';
import { Modal, ModalHeader } from '../components/SendModals.jsx';
import { copyText, newPassword } from './Clients.jsx';
import { ACCESS_TYPES, accessLabel, EDITABLE_TYPES, FEATURES, SWITCHES } from '../../../server/shared/permissions.js';
import '../modals.css';
import '../auth.css';
import '../collections.css'; // the pager
import '../team.css';

const PAGE = 10;
const userPath = (id) => `/team/users/${encodeURIComponent(id)}`;

export default function Team() {
  const [tab, setTab] = useState('users');
  const [team, setTeam] = useState(null); // users and slots
  const [config, setConfig] = useState(null); // permissions, groups, assignments
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null); // { type: 'invite' | 'edit' | 'slots' | 'group', ... }
  const [toast, showToast] = useToast();
  // Stays the same between refreshes: a new one would make an open dialog take the keyboard focus again.
  const close = useCallback(() => setDialog(null), []);

  const loadTeam = useCallback(() => api('/team').then(setTeam), []);
  const loadConfig = useCallback(() => api('/access/config').then(setConfig), []);
  const load = useCallback(() => {
    setError('');
    Promise.all([loadTeam(), loadConfig()]).catch((err) => setError(err.message));
  }, [loadTeam, loadConfig]);

  useEffect(() => {
    load();
    const timer = setInterval(() => loadTeam().catch(() => {}), 15_000); // who is signed in changes on its own
    return () => clearInterval(timer);
  }, [load, loadTeam]);

  /** Runs a change, reloads and says how it went. Resolves true when it worked. */
  async function act(work, done) {
    try {
      await work();
      await Promise.all([loadTeam(), loadConfig()]);
      if (done) showToast(done);
      return true;
    } catch (err) {
      showToast(err.message, 'red');
      return false;
    }
  }

  return (
    <div className="page team-page">
      <div className="team-top">
        <button type="button" className="team-btn" onClick={() => setDialog({ type: 'slots' })} disabled={!team}>
          Buy Slots
        </button>
        {team?.canInvite !== false && (
          <button type="button" className="team-btn" onClick={() => setDialog({ type: 'invite' })} disabled={!team}>
            Invite User
          </button>
        )}
      </div>

      <div className="team-tabs" role="tablist">
        {[
          ['users', 'Users'],
          ['permissions', 'Users Permission'],
        ].map(([id, label]) => (
          <button type="button" role="tab" key={id} aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {error && (
        <p className="form-error">
          {error}{' '}
          <button type="button" className="link-btn" onClick={load}>
            Try again
          </button>
        </p>
      )}
      {(!team || !config) && !error && (
        <div className="loading-card">
          <Loader2 className="spin" size={16} /> Loading users…
        </div>
      )}

      {team && config && tab === 'users' && (
        <>
          <UserTable team={team} act={act} onEdit={(user) => setDialog({ type: 'edit', user })} />
          {team.support && team.canInvite && <SupportAccess support={team.support} act={act} />}
          <Assignments config={config} users={team.users} act={act} />
          <Groups config={config} users={team.users} act={act} onEdit={(group) => setDialog({ type: 'group', group })} />
        </>
      )}
      {team && config && tab === 'permissions' && <Permissions config={config} setConfig={setConfig} showToast={showToast} />}

      {dialog?.type === 'invite' && <InviteUser onClose={close} onAdded={loadTeam} showToast={showToast} />}
      {dialog?.type === 'edit' && <EditUser user={dialog.user} onClose={close} act={act} />}
      {dialog?.type === 'slots' && team && <Slots team={team} onClose={close} act={act} />}
      {dialog?.type === 'group' && config && <GroupForm group={dialog.group} users={team?.users ?? []} customers={config.customers} onClose={close} act={act} />}
      <Toast toast={toast} />
    </div>
  );
}

// ------------------------------------------------------------------ users

function UserTable({ team, act, onEdit }) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(team.users.length / PAGE));
  const current = Math.min(page, pages);
  const rows = team.users.slice((current - 1) * PAGE, current * PAGE);
  const name = (u) => u.name || u.email;

  const remove = (u) => window.confirm(`Delete ${name(u)}?\n\nThey are signed out and can no longer sign in.`) && act(() => api(userPath(u.id), { method: 'DELETE' }), `${name(u)} was deleted`);
  const signOut = (u) => act(() => api(`${userPath(u.id)}/logout`, { method: 'POST' }), u.self ? 'Your other devices were signed out' : `${name(u)} was signed out`);

  return (
    <>
      <div className="team-card team-scroll">
        <table className="team-table">
          <thead>
            <tr>
              <th>Email</th>
              <th>Name</th>
              <th>Status</th>
              <th>Edit user</th>
              <th>Delete user</th>
              <th>Devices</th>
              <th aria-label="Sign out" />
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id}>
                <td>
                  {u.email}
                  <small>{u.role === 'user' ? accessLabel(u.access) : u.role === 'superadmin' ? 'Super admin' : 'Admin'}</small>
                </td>
                <td>{u.name}</td>
                <td>{!u.active ? 'Switched off' : u.status}</td>
                <td>
                  {u.canEdit && (
                    <button type="button" className="team-icon" onClick={() => onEdit(u)} aria-label={`Edit ${name(u)}`} title="Edit">
                      <Pencil size={16} />
                    </button>
                  )}
                </td>
                <td>
                  {u.canDelete && (
                    <button type="button" className="team-icon danger" onClick={() => remove(u)} aria-label={`Delete ${name(u)}`} title="Delete">
                      <Trash2 size={16} />
                    </button>
                  )}
                </td>
                <td>{u.devices}</td>
                <td>
                  {u.self && u.devices <= 1 ? (
                    <span className="team-muted">This device</span>
                  ) : u.devices > 0 && u.canSignOut ? (
                    <button type="button" className="team-logout" onClick={() => signOut(u)}>
                      {u.self ? 'Logout others' : 'Logout'}
                    </button>
                  ) : (
                    <span className="team-muted">{u.devices > 0 ? 'Logged in' : 'Not logged in'}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="team-pager">
        <Pagination page={current} pages={pages} onPage={setPage} />
      </div>
    </>
  );
}

// --------------------------------------------------------- support access

function SupportAccess({ support, act }) {
  const on = support.until > Date.now();
  const set = () => act(() => api('/team/support', { method: 'PUT', body: { on: !on } }), on ? 'Support access switched off' : 'Support access switched on');
  return (
    <section className="team-card team-support">
      <div>
        <h2>Allow support access</h2>
        <p className="team-hint">
          {on
            ? `Your provider can see your figures, read-only, until ${new Date(support.until).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}.`
            : `Off: your provider cannot see your figures or your customers. Switch it on when you need help; it switches off after ${support.hours} hours.`}
        </p>
      </div>
      <button type="button" role="switch" aria-checked={on} aria-label="Allow support access" className="team-switch" onClick={set}>
        <span>{on ? 'On' : 'Off'}</span>
        <i />
      </button>
    </section>
  );
}

// ------------------------------------------------- tally groups per user

const groupValue = (row) => (row.group ? `${row.kind}:${row.group}` : '');

function Assignments({ config, users, act }) {
  const saved = useMemo(() => config.assignments.map((a) => ({ ...a })), [config.assignments]);
  const [rows, setRows] = useState(null); // null = showing what is saved
  const shown = rows ?? saved;
  const list = shown.length ? shown : [{ kind: 'tally', group: '', userIds: [] }];
  const people = users.filter((u) => u.role === 'user');
  const change = (index, next) => setRows(list.map((row, i) => (i === index ? { ...row, ...next } : row)));
  const complete = list.filter((row) => row.group);

  async function save() {
    if (await act(() => api('/access/assignments', { method: 'PUT', body: { assignments: complete } }), 'Saved')) setRows(null);
  }

  return (
    <section className="team-card">
      <h2>Assign Users to Tally Group</h2>
      <p className="team-hint">A user whose access type has “All Debtor Access” off sees only the customers of the groups assigned to them here.</p>
      <div className="team-scroll">
        <table className="team-table assign">
          <thead>
            <tr>
              <th>S.No.</th>
              <th>Tally group</th>
              <th>Assigned users</th>
              <th aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {list.map((row, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>
                  <select
                    value={groupValue(row)}
                    onChange={(e) => {
                      const [kind, ...rest] = e.target.value.split(':');
                      change(i, e.target.value ? { kind, group: rest.join(':') } : { kind: 'tally', group: '' });
                    }}
                    aria-label={`Tally group, line ${i + 1}`}
                  >
                    <option value="">Please select</option>
                    <optgroup label="Tally groups">
                      {config.tallyGroups.map((g) => (
                        <option key={g} value={`tally:${g}`}>
                          {g}
                        </option>
                      ))}
                    </optgroup>
                    {config.groups.length > 0 && (
                      <optgroup label="Your groups">
                        {config.groups.map((g) => (
                          <option key={g.id} value={`custom:${g.id}`}>
                            {g.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </td>
                <td>
                  <UserChips people={people} value={row.userIds} onChange={(userIds) => change(i, { userIds })} />
                </td>
                <td>
                  <button type="button" className="team-icon" onClick={() => setRows(list.filter((_, n) => n !== i))} aria-label={`Remove line ${i + 1}`} title="Remove">
                    <Trash2 size={20} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="team-foot">
        <button type="button" className="btn-cancel" onClick={() => setRows([...list, { kind: 'tally', group: '', userIds: [] }])}>
          Add another tally group
        </button>
        <button type="button" className="team-btn" onClick={save} disabled={rows === null}>
          Save
        </button>
      </div>
    </section>
  );
}

function UserChips({ people, value, onChange }) {
  const chosen = value.map((id) => people.find((u) => u.id === id)).filter(Boolean);
  const rest = people.filter((u) => !value.includes(u.id));
  return (
    <div className="team-chips">
      {chosen.map((u) => (
        <span key={u.id}>
          {u.name || u.email}
          <button type="button" onClick={() => onChange(value.filter((id) => id !== u.id))} aria-label={`Remove ${u.name || u.email}`}>
            <X size={12} />
          </button>
        </span>
      ))}
      <select value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])} aria-label="Add a user" disabled={!rest.length}>
        <option value="">{people.length ? (rest.length ? '+ Add user' : 'All users added') : 'Invite a user first'}</option>
        {rest.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name || u.email}
          </option>
        ))}
      </select>
    </div>
  );
}

// ------------------------------------------------------------ own groups

function Groups({ config, users, act, onEdit }) {
  const nameOf = (id) => {
    const u = users.find((x) => x.id === id);
    return u ? u.name || u.email : '—';
  };
  const remove = (g) => window.confirm(`Delete the group “${g.name}”?`) && act(() => api(`/access/groups/${encodeURIComponent(g.id)}`, { method: 'DELETE' }), 'Group deleted');
  return (
    <section className="team-card">
      <h2 className="centred">Groups</h2>
      <p className="team-hint centred">Make your own group of customers when the Tally groups do not match how your team is divided.</p>
      {config.groups.length > 0 && (
        <div className="team-scroll">
          <table className="team-table">
            <thead>
              <tr>
                <th>Group</th>
                <th>Owner</th>
                <th>Members</th>
                <th>Customers</th>
                <th>Edit</th>
                <th>Delete</th>
              </tr>
            </thead>
            <tbody>
              {config.groups.map((g) => (
                <tr key={g.id}>
                  <td>{g.name}</td>
                  <td>{nameOf(g.ownerId)}</td>
                  <td>{g.members?.length ?? 0}</td>
                  <td>{g.parties.length}</td>
                  <td>
                    <button type="button" className="team-icon" onClick={() => onEdit(g)} aria-label={`Edit ${g.name}`}>
                      <Pencil size={16} />
                    </button>
                  </td>
                  <td>
                    <button type="button" className="team-icon danger" onClick={() => remove(g)} aria-label={`Delete ${g.name}`}>
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="team-centre">
        <button type="button" className="team-btn" onClick={() => onEdit(null)}>
          <Plus size={14} /> Add New Group
        </button>
      </div>
    </section>
  );
}

function GroupForm({ group, users, customers, onClose, act }) {
  const [company, setCompany] = useState('');
  const [organization, setOrganization] = useState(group?.organization ?? '');
  const [name, setName] = useState(group?.name ?? '');
  const [ownerId, setOwnerId] = useState(group?.ownerId ?? '');
  const [members, setMembers] = useState(group?.members ?? []);
  const [weeklyReport, setWeeklyReport] = useState(group?.weeklyReport ?? false);
  const [parties, setParties] = useState(group?.parties ?? []);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shown = customers.filter((c) => c.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 200);
  const others = users.filter((u) => u.id !== ownerId && u.role !== 'superadmin');
  const organizations = [...new Set([company, group?.organization].filter(Boolean))];

  useEffect(() => {
    api('/status')
      .then((s) => setCompany(s.company ?? ''))
      .catch(() => {});
  }, []);

  async function submit(e) {
    e.preventDefault();
    // Asked for only when there is somebody to choose.
    if (others.length && !members.some((id) => id !== ownerId)) return setError('Add at least one other member.');
    setError('');
    setBusy(true);
    const path = group ? `/access/groups/${encodeURIComponent(group.id)}` : '/access/groups';
    const body = { organization, name, ownerId, members, weeklyReport, parties };
    if (await act(() => api(path, { method: group ? 'PUT' : 'POST', body }), 'Group saved')) onClose();
    else setBusy(false);
  }

  return (
    <Modal onClose={onClose} labelledBy="group-title" className="auth-modal group-modal">
      <ModalHeader id="group-title" title={group ? 'Edit Group' : 'Add Group'} onClose={onClose} />
      <form onSubmit={submit}>
        <label className="auth-field required">
          <span>Organization:</span>
          <select value={organization} onChange={(e) => setOrganization(e.target.value)} required>
            <option value="" />
            {organizations.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>
        <label className="auth-field required">
          <span>Group Name:</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Enter Group Name" maxLength={80} required />
        </label>
        <label className="auth-field required">
          <span>Group Owner:</span>
          <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)} required>
            <option value="" />
            {users
              .filter((u) => u.role !== 'superadmin')
              .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name || u.email}
                </option>
              ))}
          </select>
        </label>
        <div className="auth-field required">
          <span>Add / Delete Other Members:</span>
          <UserChips people={others} value={members} onChange={setMembers} />
        </div>
        <div className="group-toggle">
          <span>Enable Weekly Report</span>
          <button type="button" role="switch" aria-checked={weeklyReport} aria-label="Enable Weekly Report" className="team-switch" onClick={() => setWeeklyReport(!weeklyReport)}>
            <i />
          </button>
          {weeklyReport && <em>Your choice is saved, but weekly reports are not sent yet.</em>}
        </div>
        <details className="group-customers">
          <summary>Customers in this group ({parties.length})</summary>
          <label className="auth-field">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search customers…" aria-label="Search customers" />
          </label>
          <div className="team-picks">
            {shown.map((c) => (
              <label key={c}>
                <input type="checkbox" checked={parties.includes(c)} onChange={() => setParties(parties.includes(c) ? parties.filter((p) => p !== c) : [...parties, c])} />
                <span>{c}</span>
              </label>
            ))}
            {!shown.length && <p>{customers.length ? 'No customer matches.' : 'Customers appear here once TallyPrime has synced.'}</p>}
          </div>
        </details>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="group-submit">
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy && <Loader2 size={13} className="spin" />} {group ? 'Save Group' : 'Add Group'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- dialogs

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

function AccessSelect({ value, onChange }) {
  return (
    <label className="auth-field">
      <span>Access</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {ACCESS_TYPES.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function PasswordField({ label, value, onChange, hint, required }) {
  return (
    <label className="auth-field">
      <span>{label}</span>
      <span className="auth-secret">
        <input value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck="false" minLength={8} required={required} />
        <button type="button" onClick={() => onChange(newPassword())} aria-label="Make a password" title="Make a password">
          <RefreshCw size={14} />
        </button>
      </span>
      <em>{hint}</em>
    </label>
  );
}

function InviteUser({ onClose, onAdded, showToast }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [access, setAccess] = useState('accountant');
  const [password, setPassword] = useState(newPassword);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [added, setAdded] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      setAdded(await api('/team/users', { method: 'POST', body: { email, name, access, password } }));
      onAdded().catch(() => {});
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const message = added && `Sign in to the dashboard: ${window.location.origin}\nUsername: ${added.email}\nPassword: ${password}\nYou will be asked to choose your own password.`;
  const thisPcOnly = ['localhost', '127.0.0.1'].includes(window.location.hostname);

  return (
    <Modal onClose={onClose} labelledBy="invite-title" className="auth-modal">
      <ModalHeader id="invite-title" title="Invite user" subtitle={added ? added.email : 'They sign in with their email and choose their own password'} onClose={onClose} />
      {added ? (
        <>
          <p className="cl-note">The user was added. Send them these details now: the password is not shown again. (No email is sent for you.)</p>
          <pre className="team-message">{message}</pre>
          {thisPcOnly && <p className="cl-warn">“{window.location.hostname}” only works on this computer. From another computer they need this computer’s network address instead.</p>}
          <div className="cl-dialog-actions">
            <button type="button" className="btn-cancel" onClick={async () => showToast((await copyText(message)) ? 'Copied' : 'Select the text and copy it')}>
              <Copy size={13} /> Copy
            </button>
            <button type="button" className="btn-primary" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={submit}>
          <label className="auth-field">
            <span>Email</span>
            <input type="text" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck="false" maxLength={60} autoFocus required />
          </label>
          <label className="auth-field">
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" />
          </label>
          <AccessSelect value={access} onChange={setAccess} />
          <PasswordField label="Starting password" value={password} onChange={setPassword} hint="They replace it at their first sign-in." required />
          <FormActions busy={busy} error={error} onClose={onClose} label="Invite user" />
        </form>
      )}
    </Modal>
  );
}

export function EditUser({ user, onClose, act }) {
  const own = user.role === 'user'; // otherwise it is the business's own account: only its password can be reset
  const [email, setEmail] = useState(user.email);
  const [name, setName] = useState(user.name);
  const [access, setAccess] = useState(user.access);
  const [active, setActive] = useState(user.active);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    const body = own ? { email, name, access, active, ...(password && { password }) } : { password };
    if (await act(() => api(userPath(user.id), { method: 'PATCH', body }), password ? 'Saved. Give them the new password.' : 'Saved')) onClose();
    else setBusy(false);
  }

  return (
    <Modal onClose={onClose} labelledBy="edit-user-title" className="auth-modal">
      <ModalHeader id="edit-user-title" title={own ? 'Edit user' : 'Reset the admin password'} subtitle={user.name || user.email} onClose={onClose} />
      <form onSubmit={submit}>
        {own && (
          <>
            <label className="auth-field">
              <span>Email</span>
              <input value={email} onChange={(e) => setEmail(e.target.value)} autoCapitalize="none" spellCheck="false" maxLength={60} required />
            </label>
            <label className="auth-field">
              <span>Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </label>
            <AccessSelect value={access} onChange={setAccess} />
            <label className="cl-check">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
              <span>
                Can sign in
                <em>Switch it off to keep the user without letting them in.</em>
              </span>
            </label>
          </>
        )}
        <PasswordField
          label="New password"
          value={password}
          onChange={setPassword}
          required={!own}
          hint={own ? 'Leave empty to keep their password.' : 'They replace it at their next sign-in.'}
        />
        <FormActions busy={busy} onClose={onClose} label="Save" />
      </form>
    </Modal>
  );
}

export function Slots({ team, onClose, act }) {
  const { used, limit } = team.slots;
  const [wanted, setWanted] = useState(String(limit ?? 5));
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    if (await act(() => api('/team/slots', { method: 'PUT', body: { limit: Number(wanted) } }), 'User slots updated')) onClose();
    else setBusy(false);
  }

  return (
    <Modal onClose={onClose} labelledBy="slots-title" className="auth-modal">
      <ModalHeader id="slots-title" title="User slots" subtitle={limit === null ? `${used} users added, no limit` : `${used} of ${limit} slots in use`} onClose={onClose} />
      {team.canSetSlots ? (
        <form onSubmit={submit}>
          <label className="auth-field">
            <span>Users this business may add</span>
            <input type="number" min="0" max="500" value={wanted} onChange={(e) => setWanted(e.target.value)} autoFocus required />
          </label>
          <FormActions busy={busy} onClose={onClose} label="Save" />
        </form>
      ) : (
        <>
          <p className="cl-note">{limit === null ? 'You can add as many users as you need.' : 'For more user slots, ask whoever supplies your dashboard.'}</p>
          <div className="cl-dialog-actions">
            <button type="button" className="btn-primary" onClick={onClose}>
              OK
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------ permissions

/** The features with the number of rows each category cell spans; the last row is fixed to Admin Rights. */
const ROWS = (() => {
  const list = [];
  for (const f of FEATURES) list.push(f);
  // "Users & Permissions" sits with the settings and cannot be given away.
  const at = list.findLastIndex((f) => f.category === 'Settings') + 1;
  list.splice(at, 0, { category: 'Settings', key: 'users', label: 'Users & Permissions', fixed: true });
  return list.map((f, i) => ({ ...f, span: list[i - 1]?.category === f.category ? 0 : list.filter((x) => x.category === f.category).length }));
})();

function Permissions({ config, setConfig, showToast }) {
  const columns = EDITABLE_TYPES.map((id) => ({ id, label: accessLabel(id), role: config.roles[id] }));

  async function change(type, changes) {
    const before = config.roles[type];
    const merged = { can: { ...before.can, ...changes.can }, switches: { ...before.switches, ...changes.switches } };
    const put = (role) => setConfig((c) => ({ ...c, roles: { ...c.roles, [type]: role } }));
    put(merged); // shown at once, and taken back if it cannot be saved
    try {
      put(await api(`/access/roles/${type}`, { method: 'PUT', body: changes }));
      showToast(`${accessLabel(type)} updated`);
    } catch (err) {
      put(before);
      showToast(err.message, 'red');
    }
  }

  /** The area switches set every row of their area; "All Debtor Access" is its own setting. */
  function flip(type, id) {
    const on = !config.roles[type].switches[id];
    const rows = FEATURES.filter((f) => f.area === id);
    change(type, { switches: { [id]: on }, can: Object.fromEntries(rows.map((f) => [f.key, on])) });
  }

  return (
    <div className="team-card team-matrix">
      <table>
        <thead>
          <tr>
            <th>Features</th>
            <th>Main Category</th>
            <th className="team-role">Admin Rights</th>
            {columns.map((c) => (
              <th className="team-role" key={c.id}>
                {c.label}
                <div className="team-switches">
                  {SWITCHES.map((s) => (
                    <button type="button" key={s.id} role="switch" aria-checked={c.role.switches[s.id]} className="team-switch" onClick={() => flip(c.id, s.id)} aria-label={`${s.label} for ${c.label}`}>
                      <span>{s.label}</span>
                      <i />
                    </button>
                  ))}
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.map((row) => (
            <tr key={row.key}>
              {row.span > 0 && (
                <th className="team-category" rowSpan={row.span} scope="rowgroup">
                  {row.category}
                </th>
              )}
              <th className="team-feature" scope="row">
                {row.label}
              </th>
              <td className="yes">YES</td>
              {columns.map((c) => {
                if (row.fixed) return <td key={c.id}>NO</td>;
                const yes = c.role.can[row.key];
                return (
                  <td key={c.id} className={yes ? 'yes' : ''}>
                    <select value={yes ? 'YES' : 'NO'} onChange={(e) => change(c.id, { can: { [row.key]: e.target.value === 'YES' } })} aria-label={`${row.label} for ${c.label}`}>
                      <option>YES</option>
                      <option>NO</option>
                    </select>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
