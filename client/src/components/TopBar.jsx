import { useState } from 'react';
import { Check, ChevronDown, Loader2, Menu, TriangleAlert, UploadCloud, UserPlus, Users, X } from 'lucide-react';
import { getMissingContacts, navigate, sendPendingToTally, timeAgo, triggerSync, useLiveData, useNow, useToast } from '../lib.js';
import { useAuth } from '../auth.jsx';
import { MenuItem, Popover, Toast } from './ui.jsx';
import { ContactsModal, Modal, ModalHeader } from './SendModals.jsx';
import { CommandSearch } from './Sidebar.jsx';
import '../topbar.css';

/**
 * The bar across the top of every screen: company, sync state, contact-details
 * prompts and the account menu.
 */
export default function TopBar({ status, onStatus, onMenu }) {
  const [toast, showToast] = useToast();
  const { user, workspace, signOut, openClient, changePassword, can, access } = useAuth();
  const manageUsers = user?.canManageUsers && access.type !== 'provider';
  const contactsAllowed = can('metric.contacts') && access.type !== 'support';
  const [modal, setModal] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [sending, setSending] = useState(false);
  const { data: missing, reload: reloadMissing } = useLiveData(contactsAllowed ? getMissingContacts : () => Promise.resolve(null));

  const company = status?.company ?? '';
  const connected = Boolean(status?.connected);
  const initial = (company.match(/[A-Za-z0-9]/) ?? ['D'])[0].toUpperCase();
  const missingCount = missing?.count ?? 0;
  const unavailable = (message) => () => showToast(message, 'red');

  async function syncNow() {
    setSyncing(true);
    try {
      const result = await triggerSync();
      onStatus?.(result.status);
      showToast('Synced with TallyPrime');
    } catch (err) {
      if (err.data?.status) onStatus?.(err.data.status);
      showToast(`Sync failed: ${err.message}`, 'red');
    } finally {
      setSyncing(false);
    }
  }

  // Entries made in the dashboard that TallyPrime does not have (yet), or refused.
  const outbox = status?.outbox;
  const sends = outbox?.enabled && can('outbox.send');
  const waiting = sends ? outbox.waiting : 0;
  const refused = sends ? outbox.failed : 0;

  async function sendAll() {
    setSending(true);
    try {
      const r = await sendPendingToTally();
      if (!r.tried) showToast('Everything is already in TallyPrime');
      else if (r.sent === r.tried) showToast(`Sent ${r.sent} ${r.sent === 1 ? 'entry' : 'entries'} to TallyPrime`);
      else showToast(`Sent ${r.sent} of ${r.tried}. ${r.firstError}`, 'red');
    } catch (err) {
      showToast(`Could not send: ${err.message}`, 'red');
    } finally {
      setSending(false);
    }
  }

  const now = useNow(5000);
  let syncLabel = 'Connecting…';
  let syncTone = 'wait';
  if (connected) {
    syncLabel = `Synced ${timeAgo(status.lastSyncAt, now)}`;
    syncTone = 'on';
  } else if (status?.lastError) {
    syncLabel = 'Offline';
    syncTone = 'off';
  }

  return (
    <header className="topbar">
      <button type="button" className="tb-hamburger" onClick={onMenu} aria-label="Open menu">
        <Menu size={20} />
      </button>
      <a className="tb-brand" href="#/dashboard" aria-label="Tally Dashboard, home">
        <img src="/favicon.svg" alt="" width="34" height="34" />
        <span>Tally Dashboard</span>
      </a>
      <Popover
        align="left"
        className="tb-menu company-menu"
        trigger={({ toggle, open }) => (
          <button type="button" className="tb-company" onClick={toggle} aria-expanded={open} aria-label="Company">
            <span>{company || 'Connecting…'}</span>
            <ChevronDown size={16} strokeWidth={2.4} />
          </button>
        )}
      >
        {(close) => (
          <>
            <MenuItem checked onClick={close}>
              {company || 'Connecting…'}
            </MenuItem>
            <p className="tb-note">
              {user?.role === 'client' || workspace
                ? 'The company read from TallyPrime through the Tally Connector.'
                : 'One company is connected in this demo. Set TALLY_COMPANY to pick another.'}
            </p>
          </>
        )}
      </Popover>

      <button type="button" className={`tb-sync ${syncTone}`} onClick={syncNow} disabled={syncing || !can('sync.manual')} title={can('sync.manual') ? 'Sync with TallyPrime now' : 'TallyPrime connection'}>
        {syncing ? <Loader2 size={11} className="spin" /> : <span className="tb-dot" />}
        {syncLabel}
      </button>

      {workspace && (
        <button type="button" className="tb-pill viewing" onClick={() => openClient('')} title="What you enter here goes to this client's books. Click to go back to your own.">
          <span className="tb-txt">Client: </span>
          <b>{workspace.name}</b>
          <X size={14} />
        </button>
      )}

      {waiting + refused > 0 && (
        <button
          type="button"
          className={`tb-pill sendout${refused ? ' refused' : ''}`}
          onClick={sendAll}
          disabled={sending}
          title={`${waiting + refused} ${waiting + refused === 1 ? 'entry' : 'entries'} made in the dashboard ${waiting + refused === 1 ? 'is' : 'are'} not in TallyPrime${refused ? ` (${refused} refused by it)` : ''}. Click to send ${waiting + refused === 1 ? 'it' : 'them'}.`}
        >
          {sending ? <Loader2 size={15} className="spin" /> : <UploadCloud size={15} />}
          <span className="tb-txt">
            {waiting && refused
              ? `${waiting} to send to TallyPrime · ${refused} refused`
              : refused
                ? `${refused} refused by TallyPrime`
                : `${waiting} to send to TallyPrime`}
          </span>
        </button>
      )}

      <div className="tb-spacer" />
      <CommandSearch />

      {contactsAllowed && (
        <button type="button" className="tb-btn primary" onClick={() => setModal({ type: 'missing' })}>
          <UserPlus size={16} strokeWidth={2.3} /> <span className="tb-txt">Set Contact Details</span>
        </button>
      )}
      {missingCount > 0 && (
        <button
          type="button"
          className="tb-pill amber"
          onClick={() => setModal({ type: 'missing' })}
          title={`${missingCount} customer${missingCount === 1 ? ' has' : 's have'} no email or phone number saved`}
        >
          <TriangleAlert size={15} /> <span className="tb-txt">Missing contact details</span>
        </button>
      )}
      {manageUsers && (
        <button type="button" className="tb-users" onClick={() => navigate('team')} aria-label="Users and permissions" title="Users and permissions">
          <Users size={19} strokeWidth={2} />
        </button>
      )}
      <Popover
        className="tb-menu"
        trigger={({ toggle, open }) => (
          <button type="button" className="tb-avatar" onClick={toggle} aria-expanded={open} aria-label="Account menu">
            {initial}
          </button>
        )}
      >
        {(close) => (
          <>
            <MenuItem onClick={close}>{company || 'Demo company'}</MenuItem>
            <MenuItem onClick={() => { close(); unavailable('Subscriptions are not part of this demo')(); }}>Manage Subscription</MenuItem>
            {user ? (
              <>
                <p className="tb-note">
                  Signed in as <b>{user.username}</b>
                </p>
                {manageUsers && <MenuItem onClick={() => { close(); navigate('team'); }}>Users &amp; permissions</MenuItem>}
                {user.canManageClients && <MenuItem onClick={() => { close(); navigate('admin/clients'); }}>Manage clients</MenuItem>}
                <MenuItem onClick={() => { close(); changePassword(); }}>Change password</MenuItem>
                <MenuItem onClick={() => { close(); signOut(); }}>Log Out</MenuItem>
              </>
            ) : (
              <MenuItem onClick={() => { close(); unavailable('Sign-in is switched off (AUTH=off)')(); }}>Log Out</MenuItem>
            )}
          </>
        )}
      </Popover>

      {modal?.type === 'missing' && (
        <MissingContactsModal
          data={missing}
          onClose={() => setModal(null)}
          onOpen={(party) => setModal({ type: 'contacts', party })}
        />
      )}
      {modal?.type === 'contacts' && (
        <ContactsModal
          key={modal.party}
          party={modal.party}
          onClose={() => {
            reloadMissing();
            setModal({ type: 'missing' });
          }}
          onSaved={showToast}
        />
      )}
      <Toast toast={toast} />
    </header>
  );
}

function MissingContactsModal({ data, onClose, onOpen }) {
  return (
    <Modal onClose={onClose} labelledBy="missing-title" className="missing-modal">
      <ModalHeader
        id="missing-title"
        title="Set contact details"
        subtitle="Customers with no saved email or phone number"
        onClose={onClose}
      />
      {!data ? (
        <div className="muted-row">
          <Loader2 size={13} className="spin" /> Loading customers…
        </div>
      ) : data.customers.length ? (
        <ul className="missing-list">
          {data.customers.map((c) => (
            <li key={c.party}>
              <span className="missing-name">{c.party}</span>
              <span className="missing-tags">
                {c.missing.map((m) => (
                  <span key={m}>{m === 'email' ? 'No email' : 'No phone'}</span>
                ))}
              </span>
              <button type="button" className="btn-cancel small" onClick={() => onOpen(c.party)}>
                Set
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="all-set">
          <Check size={15} /> Every customer has contact details saved.
        </p>
      )}
    </Modal>
  );
}
