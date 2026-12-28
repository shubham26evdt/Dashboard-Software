// The Tally Connector window. It only talks to the little server inside the connector (agent.js).

import { linkScene, water } from './scene.js';

const $ = (selector) => document.querySelector(selector);
const token = $('meta[name="ui-token"]').content;

const icons = {
  building: '<path d="M3 21h18M5 21V5l8-2v18M13 9h6v12M8 9h2M8 13h2M8 17h2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  support: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="4"/><path d="M4.9 4.9l4.3 4.3M14.8 9.2l4.3-4.3M14.8 14.8l4.3 4.3M9.2 14.8l-4.3 4.3"/>',
  backup: '<path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.8A6 6 0 0 0 4.3 12.5 3.5 3.5 0 0 0 6.5 19z"/><path d="M12 16v-5M9.5 13.5 12 11l2.5 2.5"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  off: '<path d="M2 2l20 20M8.5 16.5a5 5 0 0 1 7 0M2 8.8a15 15 0 0 1 4.2-2.6M10.7 5.1A15 15 0 0 1 22 8.8M5 12.9a10 10 0 0 1 5.2-2.7M13.9 10.3A10 10 0 0 1 19 12.9M12 20h.01"/>',
  on: '<path d="M5 12.6a11 11 0 0 1 14 0M1.4 9a16 16 0 0 1 21.2 0M8.5 16.1a6 6 0 0 1 7 0M12 20h.01"/>',
  funnel: '<path d="M3 4h18l-7 8.5V19l-4 2v-8.5z"/>',
  trash: '<path d="M8 3h8l1 2h4v2H3V5h4zM5 8h14l-1.2 12.1A2 2 0 0 1 15.8 22H8.2a2 2 0 0 1-2-1.9z"/>',
};
const icon = (name) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`;
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

let state = null;
const PAGE_IDS = ['companies', 'settings', 'support', 'backup'];
let page = PAGE_IDS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'companies';
let lastDrawn = '';
let filter = 'all'; // the Status column's filter
let filterOpen = false;
const selected = new Set(); // ticked rows on My Companies
let modal = null; // { kind: 'connect' | 'add' }

async function api(path, body) {
  try {
    const res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-ui-token': token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && !data.error) data.error = `Something went wrong (HTTP ${res.status}).`;
    return data;
  } catch {
    return { ok: false, error: 'The connector is not answering. It may have been stopped: start it again from the Desktop icon.' };
  }
}

let toastTimer;
function toast(text, bad = false) {
  const el = $('#toast');
  el.textContent = text;
  el.className = `toast show${bad ? ' bad' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = 'toast'), bad ? 7000 : 2800);
}

function when(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  const day = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${day}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}
const clock = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const size = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

// ------------------------------------------------------------------ status

/** One sentence each for "is it working", and if not, why. */
function health(s) {
  if (!s.configured) return { ok: false, reason: 'Connect this PC to your dashboard to start syncing.' };
  if (s.tally.reachable === false) return { ok: false, reason: s.tally.error || 'TallyPrime is not answering.' };
  if (s.dashboard.status === 'error') return { ok: false, reason: s.dashboard.error };
  if (s.dashboard.status !== 'connected' || s.tally.reachable === null) return { ok: false, reason: 'Connecting...', wait: true };
  // Just linked: the dashboard has not read TallyPrime since, and its last word is still that this connector was missing.
  if (!s.server.connected && !s.server.lastSyncAt && (!s.server.lastError || /^The Tally Connector is not connected/.test(s.server.lastError))) return { ok: false, wait: true, reason: 'Linked to the dashboard. Waiting for it to read TallyPrime for the first time (this can take a minute).' };
  if (s.server.lastError && !s.server.connected && !s.server.lastSyncAt) return { ok: false, reason: `The dashboard could not read TallyPrime yet: ${s.server.lastError}` };
  const every = s.settings.autoSync ? `The dashboard reads TallyPrime every ${s.settings.intervalMinutes} minute${s.settings.intervalMinutes === 1 ? '' : 's'}.` : 'Auto Sync is off: the dashboard reads TallyPrime only when you press "Manually Sync Now".';
  // TallyPrime does one thing at a time: while it is busy (or a message box is waiting there) it stays quiet for a while. That is not a break.
  const busy = s.tally.busy ? ' TallyPrime is busy at the moment (or a message box is waiting for a click): the link stays on.' : '';
  return { ok: true, reason: `Linked to your dashboard at ${s.settings.dashboardUrl}. ${every}${busy}` };
}

/** The status of one company row: { kind: 'ok' | 'bad' | 'wait' | 'idle', label, title, synced }. */
function rowStatus(s, h, name, synced) {
  if (!synced) return { kind: 'idle', label: 'Not synced', title: 'The dashboard reads one company for each connection key: the first one in this list.' };
  if (!h.ok) return h.wait ? { kind: 'wait', label: 'Connecting', title: h.reason } : { kind: 'bad', label: 'Disconnected', title: h.reason };
  const open = s.tally.companies;
  if (open.length && !open.some((c) => same(c.name, name))) return { kind: 'bad', label: 'Not open in Tally', title: `Open ${name} in TallyPrime. The dashboard can only read a company that is open there.` };
  if (s.server.lastSyncAt && (!s.server.company || same(s.server.company, name))) return { kind: 'ok', label: 'Connected' };
  return { kind: 'wait', label: 'Waiting for sync', title: 'The dashboard reads it at the next sync, or press "Manually Sync Now".' };
}

const pill = (st) => `<span class="pill ${st.kind}"${st.title ? ` title="${esc(st.title)}"` : ''}>${st.plain ? '' : st.kind === 'bad' ? icon('off') : st.kind === 'ok' ? icon('on') : st.kind === 'wait' ? icon('refresh') : ''} ${esc(st.label)}</span>`;

const linkWord = (h) => (h.ok ? 'connected' : h.wait ? 'connecting...' : 'not connected');

/** The first thing to see: is it working, why not, and the button to press. Before the sign-in, the sign-in card is beside it. */
function hero(s, h) {
  const side = s.configured ? linkScene({ tallyUp: s.tally.reachable === true, dashboardUp: s.dashboard.status === 'connected', linked: h.ok }) : connectCard();
  const buttons = `<div class="hero-do"><button class="btn" id="syncNow">${icon('refresh')} Manually Sync Now</button><button class="btn deep" id="openDashboard">Open Dashboard</button></div>`;
  return `<section class="hero">${water}<div class="hero-in${s.configured ? '' : ' signin'}">
      <div><h1>Your Tally is ${linkWord(h)}</h1><p>${esc(h.reason)}</p>${s.configured ? buttons : ''}</div>
      ${side}
    </div></section>`;
}

// ------------------------------------------------------------------- pages

const FILTERS = { all: 'All', ok: 'Connected', bad: 'Disconnected', wait: 'Waiting', idle: 'Not synced' };

function companiesPage(s) {
  const h = health(s);
  if (!s.configured) return hero(s, h);

  const added = s.settings.companies;
  // Nothing added yet: show what TallyPrime has open, and the dashboard reads TallyPrime's active company.
  const rows = (added.length ? added : s.tally.companies).map((c, i) => {
    const synced = added.length ? i === 0 : s.server.company ? same(c.name, s.server.company) : i === 0;
    const open = s.tally.companies.find((o) => same(o.name, c.name));
    return { ...c, ledgers: open?.ledgers ?? null, synced, status: rowStatus(s, h, c.name, synced) };
  });
  for (const name of [...selected]) if (!added.some((c) => same(c.name, name))) selected.delete(name);
  const shown = rows.filter((r) => filter === 'all' || r.status.kind === filter);

  const html = shown
    .map((r) => {
      const ledgers = r.ledgers == null ? '-' : r.ledgers.toLocaleString('en-IN');
      let action;
      if (!added.length) action = `<button class="btn small" data-add="${esc(r.name)}">+ Add</button>`;
      else {
        const label = r.path ? `<span class="act-label set" title="${esc(r.path)}">${esc(r.path.split(/[\\/]/).filter(Boolean).slice(-2).join('\\'))}</span>` : '';
        action = `<div class="act">${label}<button class="btn small" data-path="${esc(r.name)}">${r.path ? 'Change Path' : 'Choose Path'}</button>
          <button class="del" data-remove="${esc(r.name)}" title="Remove ${esc(r.name)}" aria-label="Remove ${esc(r.name)}">${icon('trash')}</button></div>`;
      }
      const tick = added.length ? `<input type="checkbox" class="box" data-tick="${esc(r.name)}" ${selected.has(r.name) ? 'checked' : ''} aria-label="Select ${esc(r.name)}" />` : '';
      return `<div class="tr row co">
        <div>${tick}</div>
        <div><div class="co-name">${esc(r.name)}</div>${r.gstin ? `<div class="co-sub">${esc(r.gstin)}</div>` : ''}</div>
        <div>${r.synced ? esc(when(s.server.lastSyncAt)) : '-'}</div>
        <div>${pill(r.status)}${r.status.kind === 'idle' && added.length ? `<div><button class="linkish" data-primary="${esc(r.name)}">Sync this one instead</button></div>` : ''}</div>
        <div class="num">${ledgers}</div>
        <div class="act-col">${action}</div>
      </div>`;
    })
    .join('');

  const empty = rows.length
    ? `<div class="empty">No company is ${esc(FILTERS[filter].toLowerCase())}.</div>`
    : `<div class="empty">${
        s.tally.reachable === false
          ? 'No company to show yet: TallyPrime is not answering. Open TallyPrime, load your company and switch its server on (see Support).'
          : s.tally.settling
            ? 'TallyPrime has just started answering. The connector waits a moment before it reads the company list, so TallyPrime is never asked for anything while it is still opening.'
            : 'No company is open in TallyPrime. Open your company there, then press Add Companies.'
      }</div>`;

  const allTicked = added.length > 0 && added.every((c) => selected.has(c.name));
  const menu = filterOpen ? `<div class="menu">${Object.entries(FILTERS).map(([id, label]) => `<button data-filter="${id}" class="${filter === id ? 'on' : ''}">${label}</button>`).join('')}</div>` : '';

  return `${hero(s, h)}<div class="wrap">
    <div class="head-row">
      <h2>My Companies <button class="icon-btn" id="refresh" title="Look again" aria-label="Look again">${icon('refresh')}</button></h2>
      <div class="head-actions">
        ${selected.size ? `<button class="btn danger" id="removeSelected">Remove selected (${selected.size})</button>` : ''}
        <button class="btn ghost" id="addCompanies">Add Companies</button>
      </div>
    </div>
    ${added.length ? '' : `<p class="sub-note">No company added yet, so the dashboard reads the company that is active in TallyPrime${s.server.company ? ` (${esc(s.server.company)})` : ''}. Add one to always sync that company.</p>`}
    <div class="card table">
      <div class="tr th">
        <div>${added.length ? `<input type="checkbox" class="box" id="tickAll" ${allTicked ? 'checked' : ''} aria-label="Select all" />` : ''}</div>
        <div>Company Name</div>
        <div>Last synced</div>
        <div class="keep"><span class="th-cell">Status <button class="th-filter${filter !== 'all' ? ' on' : ''}" id="filter" title="Show only..." aria-label="Filter by status">${icon('funnel')}</button>${menu}</span></div>
        <div class="num">Ledgers</div>
        <div class="act-col">Action</div>
      </div>
      ${html || empty}
    </div></div>`;
}

let useKey = false; // the connect card: a connection key instead of the username and password

function connectCard() {
  const url = state?.settings.dashboardUrl ?? '';
  const fields = useKey
    ? `<div class="field"><label for="key">Connection key</label><input id="key" type="text" placeholder="XXXX-XXXX-XXXX-XXXX" autocomplete="off" spellcheck="false" /></div>`
    : `<div class="field"><label for="username">Username</label><input id="username" type="text" placeholder="The one you use on the dashboard" autocomplete="username" spellcheck="false" /></div>
       <div class="field"><label for="password">Password</label><input id="password" type="password" placeholder="Your dashboard password" autocomplete="current-password" /></div>`;
  return `<div class="card connect">
    <h2>Sign in to connect TallyPrime</h2>
    <p>${useKey ? 'Paste the connection key your administrator gave you.' : 'Use the same username and password as on the dashboard. This PC then syncs your own TallyPrime.'}</p>
    <div id="connectErr"></div>
    <div class="field"><label for="url">Dashboard address</label><input id="url" type="text" value="${esc(url)}" placeholder="https://dashboard.example.com" autocomplete="off" spellcheck="false" /></div>
    ${fields}
    <div class="save-row"><button class="linkish" id="toggleKey">${useKey ? 'Use my username and password' : 'Use a connection key instead'}</button><button class="btn" id="connect">Connect</button></div>
  </div>`;
}

const toggle = (id, label, on, help) =>
  `<div class="tg-row"><div class="tg" title="${esc(help)}"><span class="tg-label">${label}</span><span class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} /><span></span></span></div></div>`;

function settingsPage(s) {
  const c = s.settings;
  const drives = s.drives.includes(c.backupDrive) ? s.drives : [c.backupDrive, ...s.drives];
  return `<div class="wrap"><h1>Settings</h1>
    <div class="card panel">
      <div class="grid">
        <div class="field"><label for="host">IP:</label><input id="host" type="text" value="${esc(c.tallyHost)}" spellcheck="false" /></div>
        <div class="field"><label for="port">PORT:</label><input id="port" type="number" min="1" max="65535" value="${esc(c.tallyPort)}" /></div>
        <div class="field"><label for="interval">Sync Interval (m):</label><input id="interval" type="number" min="1" max="1440" value="${esc(c.intervalMinutes)}" /></div>
        <div></div>
        ${toggle('auto', 'Auto Sync:', c.autoSync, 'On: the dashboard reads TallyPrime by itself, every Sync Interval. Off: only when you press "Manually Sync Now".')}
        ${toggle('reverse', 'Reverse Sync:', c.reverseSync, 'Lets the dashboard write what you create there (invoices, receipts, ledgers ...) into TallyPrime. Off: read only.')}
      </div>
      <p class="live" id="tallyLive"></p>
    </div>
    <div class="card panel">
      <h3>Advance Settings</h3>
      <div class="grid">
        ${toggle('zip', 'ZIP Sync:', c.zipSync, 'Compresses what is sent to the dashboard: much less internet data and faster syncs. Leave it on.')}
        <div class="field" title="One request at a time, with this pause between them, so TallyPrime is never flooded (250 is a good value). 0 = requests go to TallyPrime together."><label for="delay">Delay Time (ms):</label><input id="delay" type="number" min="0" max="5000" step="50" value="${esc(c.delayMs)}" /></div>
        ${toggle('backup', 'Tally Backup:', c.backup, 'Once a day, zips the data folder of each company that has a path (My Companies > Choose Path) onto the drive chosen here.')}
        <div class="field"><label for="drive">Select Drive :</label><select id="drive">${drives.map((d) => `<option ${d === c.backupDrive ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></div>
      </div>
    </div>
    <div class="card panel">
      <h3>Dashboard</h3>
      <div class="grid">
        <div class="field wide"><label for="url">Address</label><input id="url" type="text" value="${esc(c.dashboardUrl)}" placeholder="https://dashboard.example.com" spellcheck="false" /></div>
        <div class="field wide"><label for="key">Connection key</label><input id="key" type="password" value="" placeholder="${s.hasKey ? 'saved: type a new key to change it' : 'XXXX-XXXX-XXXX-XXXX'}" autocomplete="off" /></div>
      </div>
    </div>
    <div class="save-row"><button class="btn" id="save">Save</button></div></div>`;
}

function backupPage(s) {
  const c = s.settings;
  const rows = c.companies
    .map((co) => {
      const running = s.backingUp.includes(co.name);
      const status = running
        ? pill({ kind: 'wait', label: 'Backing up...', plain: true })
        : co.lastBackupError
          ? `${pill({ kind: 'bad', label: 'Failed', title: co.lastBackupError, plain: true })}<div class="small-err">${esc(co.lastBackupError)}</div>`
          : co.lastBackupAt
            ? pill({ kind: 'ok', label: 'Backed up', plain: true })
            : pill({ kind: 'idle', label: co.path ? 'No backup yet' : 'No path chosen', plain: true });
      return `<div class="tr row bk">
        <div><div class="co-name">${esc(co.name)}</div>${co.gstin ? `<div class="co-sub">${esc(co.gstin)}</div>` : ''}</div>
        <div class="path">${co.path ? esc(co.path) : '<button class="btn small" data-path="' + esc(co.name) + '">Choose Path</button>'}</div>
        <div>${esc(when(co.lastBackupAt))}</div>
        <div>${status}</div>
        <div class="act"><button class="btn small" data-backup="${esc(co.name)}" ${!co.path || running ? 'disabled' : ''}>Back up now</button><button class="btn small ghost" data-open="${esc(co.name)}">Open</button></div>
      </div>`;
    })
    .join('');
  const files = c.companies
    .map((co) => (s.backups[co.name] ?? []).map((f) => `<li><div>${esc(f.name)}</div><span>${esc(size(f.bytes))} &middot; ${esc(when(f.at))}</span></li>`).join(''))
    .join('');
  return `<div class="wrap"><h1>Tally Backup</h1>
    <p class="lead">A zip of each company's TallyPrime data folder, kept on this PC. The newest 7 of each company are kept.</p>
    ${c.backup ? '' : '<div class="off-note">The daily backup is off. Switch on <b>Tally Backup</b> in Settings to back up every day by itself, or press Back up now.</div>'}
    <div class="card panel"><div class="bk-top">
      <div class="where">Backups go to <b>${esc(s.backupRoot)}</b> (drive ${esc(c.backupDrive)}, change it in Settings &gt; Select Drive).</div>
      <div class="head-actions"><button class="btn ghost" data-open="">Open folder</button><button class="btn" id="backupAll" ${c.companies.some((co) => co.path) ? '' : 'disabled'}>Back up all now</button></div>
    </div></div>
    <div class="card table">
      <div class="tr th bk"><div>Company Name</div><div>Data folder</div><div>Last backup</div><div>Status</div><div class="act-col">Action</div></div>
      ${rows || '<div class="empty">Add a company on My Companies first, then choose its path.</div>'}
    </div>
    <div class="card panel"><h3>Recent backups</h3><ul class="files">${files || '<li>None yet.</li>'}</ul></div></div>`;
}

function supportPage(s) {
  const h = health(s);
  const row = (good, text) => `<li><span class="dot ${good === null ? 'wait' : good ? 'ok' : 'bad'}">${good === null ? '' : good ? '&#10003;' : '!'}</span><div>${text}</div></li>`;
  const last = s.server.lastSyncAt ? `Last sync: ${esc(when(s.server.lastSyncAt))}` : 'Not synced yet';
  return `<div class="wrap"><h1>Support</h1>
    <div class="card panel">
      <h3>Is everything working?</h3>
      <ul class="checks">
        ${row(s.tally.reachable, s.tally.reachable === false ? esc(s.tally.error) : `TallyPrime answers at ${esc(s.tallyUrl)}`)}
        ${row(s.configured ? s.dashboard.status === 'connected' : false, s.dashboard.status === 'connected' ? `Connected to the dashboard at ${esc(s.settings.dashboardUrl)}` : esc(s.dashboard.error || 'Not connected to the dashboard yet'))}
        ${row(h.ok ? Boolean(s.server.lastSyncAt) : null, last)}
      </ul>
    </div>
    <div class="card panel"><h3>Tally Connectivity Checklist</h3>${checklist(s)}</div>
    <div class="card panel">
      <h3>Recent activity</h3>
      <ul class="log">${s.activity.map((a) => `<li><time>${esc(clock(a.at))}</time><span class="${a.level === 'warn' ? 'warn' : ''}">${esc(a.text)}</span></li>`).join('') || '<li>Nothing yet.</li>'}</ul>
    </div></div>`;
}

/** The four steps, each with what the connector sees right now. */
function checklist(s) {
  const open = s.tally.companies;
  const target = s.settings.companies[0]?.name;
  const seen = (ok, yes, no) => (ok === null ? '' : `<span class="status${ok ? '' : ' bad'}">${esc(ok ? yes : no)}</span>`);
  return `<ol class="steps">
    <li><b>Check if the companies are open in Tally.</b><span>Ensure that the required company is open in TallyPrime before proceeding.</span>
      <span>${seen(s.tally.reachable && !s.tally.settling ? open.length > 0 : null, `Open now: ${open.map((c) => c.name).join(', ')}`, 'No company is open in TallyPrime.')}</span></li>
    <li><b>Ensure the ODBC port is configured.</b><span>Go to TallyPrime &gt; F1 (Help) &gt; Settings &gt; Connectivity &gt; Client/Server Configuration. Set 'TallyPrime acts as' to 'Both', 'Enable ODBC' to Yes and Port to ${esc(s.settings.tallyPort)}. Then restart TallyPrime.</span>
      <span>${seen(s.tally.reachable, `TallyPrime answers at ${s.tallyUrl}.`, s.tally.error || `Nothing answers at ${s.tallyUrl}.`)}</span></li>
    <li><b>Close Tally on other systems in Multi-User mode.</b><span>If you use TallyPrime in multi-user mode, close it on all other systems and restart it on this PC, where the Tally Connector runs.</span></li>
    <li><b>Ensure the company name matches in the Tally Connector.</b><span>The company added on My Companies must be the one open in TallyPrime, with exactly the same name.</span>
      <span>${seen(s.tally.reachable && target && open.length ? open.some((c) => same(c.name, target)) : null, `${target} is open in TallyPrime.`, `${target} is not open in TallyPrime.`)}</span></li>
  </ol>`;
}

// ----------------------------------------------------------------- modals

function modalHtml(s) {
  if (!modal) return '';
  if (modal.kind === 'connect') {
    return `<div class="overlay" data-close-bg><div class="modal" role="dialog" aria-modal="true" aria-labelledby="mTitle">
      <div class="modal-head"><h3 id="mTitle">Companies</h3><button class="x" data-close aria-label="Close">&times;</button></div>
      <div class="modal-body">
        <div class="alert">*Please connect your Tally to Sync Now !</div>
        <p>You are not connected so your requested data cannot be fetched. Don't worry, this is our 4 step process to sync your Tally.</p>
        <div class="checklist"><h4>Tally Connectivity Checklist</h4>${checklist(s)}</div>
        <button class="btn block" id="modalRefresh">Refresh</button>
      </div></div></div>`;
  }
  const open = s.tally.companies;
  const added = s.settings.companies;
  const list = open
    .map((c) => {
      const has = added.some((a) => same(a.name, c.name));
      return `<li><label><input type="checkbox" class="box" data-pick="${esc(c.name)}" ${has ? 'checked disabled' : ''} />
        <div><div class="co-name">${esc(c.name)}</div>${c.gstin ? `<div class="co-sub">${esc(c.gstin)}</div>` : ''}</div>${has ? '<span class="done">Added</span>' : ''}</label></li>`;
    })
    .join('');
  return `<div class="overlay" data-close-bg><div class="modal" role="dialog" aria-modal="true" aria-labelledby="mTitle">
    <div class="modal-head"><h3 id="mTitle">Add Companies</h3><button class="x" data-close aria-label="Close">&times;</button></div>
    <div class="modal-body">
      <p>The companies open in TallyPrime now. ${added.length ? `The dashboard keeps reading <b>${esc(added[0].name)}</b>; the others wait in the list.` : 'The first one you add is the one the dashboard reads.'}</p>
      ${list ? `<ul class="pick">${list}</ul>` : '<p class="err">No company is open in TallyPrime. Open your company there and press Refresh.</p>'}
      <div class="save-row"><button class="btn ghost" id="modalRefreshList">Refresh</button><button class="btn" id="modalAdd">Add</button></div>
    </div></div></div>`;
}

function drawModal() {
  if (!state) return;
  const html = modalHtml(state);
  if (modal?.drawn === html) return;
  // Keep the ticks someone is making in Add Companies across a redraw.
  const ticked = [...document.querySelectorAll('[data-pick]:checked:not(:disabled)')].map((b) => b.dataset.pick);
  $('#modal').innerHTML = html;
  for (const name of ticked) {
    const box = [...document.querySelectorAll('[data-pick]')].find((b) => b.dataset.pick === name);
    if (box) box.checked = true;
  }
  if (modal) modal.drawn = html;
}

function openModal(kind) {
  modal = { kind };
  drawModal();
}
function closeModal() {
  modal = null;
  $('#modal').innerHTML = '';
}

// ----------------------------------------------------------------- drawing

const PAGES = { companies: ['My Companies', 'building'], settings: ['Settings', 'settings'], support: ['Support', 'support'], backup: ['Tally Backup', 'backup'] };

/** Only touches the page when something changed, so a button keeps the focus (this runs every 2 seconds). */
function put(selector, html) {
  const el = $(selector);
  if (el.drawn !== html) el.innerHTML = el.drawn = html;
}

function drawChrome() {
  const h = health(state);
  put('#nav', Object.entries(PAGES).map(([id, [label, ic]]) => `<button class="nav-item${id === page ? ' active' : ''}" data-page="${id}"${id === page ? ' aria-current="page"' : ''}>${icon(ic)}${label}</button>`).join(''));
  put('#version', `v${esc(state.version)}`);
  put('#logout', `${icon('logout')}<span>Logout</span>`);
  $('#logout').hidden = !state.hasKey;
  $('#linkState').className = `link-state ${h.ok ? 'ok' : h.wait ? 'wait' : 'bad'}`;
  $('#linkState').hidden = page === 'companies'; // that page says it in large letters
  put('#linkState', `${icon(h.ok ? 'on' : h.wait ? 'refresh' : 'off')} Tally ${linkWord(h)}`);
  const name = state.settings.accountName || state.settings.companies[0]?.name || state.server.company || '';
  const pc = state.pcName ? `PC: ${state.pcName}` : '';
  put('#brandName', esc(name || pc));
  put('#brandSub', esc([state.settings.accountUser, name ? pc : ''].filter(Boolean).join(' on ')));
}

/** Draws the page again and gives the focus back to the button that had it. */
function putMain(html) {
  const was = $('#main').contains(document.activeElement) ? document.activeElement : null;
  const attr = was && [...was.attributes].find((a) => a.name === 'id' || a.name.startsWith('data-'));
  $('#main').innerHTML = html;
  if (attr) $('#main').querySelector(`[${attr.name}="${CSS.escape(attr.value)}"]`)?.focus({ preventScroll: true });
}

function drawLive() {
  const el = $('#tallyLive');
  if (!el || !state) return;
  const up = state.tally.reachable;
  el.className = `live ${up ? 'ok' : up === false ? 'bad' : ''}`;
  el.textContent = up ? `TallyPrime answers at ${state.tallyUrl}.` : up === false ? state.tally.error : 'Checking TallyPrime...';
}

function draw(force = false) {
  if (!state) return;
  drawChrome();
  drawModal();
  if (page === 'settings') {
    if (force || lastDrawn !== 'settings') {
      putMain(settingsPage(state));
      lastDrawn = 'settings';
    }
    drawLive();
    return;
  }
  const typing = document.activeElement?.tagName === 'INPUT' && $('main').contains(document.activeElement) && document.activeElement.type !== 'checkbox';
  const body = JSON.stringify([page, state, filter, filterOpen, [...selected]]);
  if (!force && (typing || body === lastDrawn)) return;
  putMain(page === 'support' ? supportPage(state) : page === 'backup' ? backupPage(state) : companiesPage(state));
  lastDrawn = body;
}

async function refresh(force = false) {
  const next = await api('/api/state');
  if (next.error) return;
  state = next;
  draw(force);
}

function use(result, okText) {
  if (result.state) state = result.state;
  if (result.ok && okText) toast(okText);
  else if (!result.ok && result.error) toast(result.error, true);
  draw(true);
  return result.ok;
}

function go(next) {
  page = next;
  history.replaceState(null, '', `#${next}`);
  filterOpen = false;
  lastDrawn = '';
  draw(true);
  scrollTo(0, 0);
}

// ----------------------------------------------------------------- actions

/** Tally and the dashboard both answering? Otherwise "Sync Now" shows the checklist instead. */
const linked = () => state.configured && state.tally.reachable === true && state.dashboard.status === 'connected';

async function syncNow(button) {
  if (!linked()) return openModal('connect');
  button.disabled = true;
  const result = await api('/api/sync', {});
  button.disabled = false;
  if (!result.ok && !linked()) openModal('connect');
  toast(result.ok ? 'Synced with the dashboard.' : result.error || 'Could not sync.', !result.ok);
  refresh(true);
}

async function connect() {
  const button = $('#connect');
  button.disabled = true;
  const result = await api('/api/connect', useKey ? { dashboardUrl: $('#url').value, key: $('#key').value } : { dashboardUrl: $('#url').value, username: $('#username').value, password: $('#password').value });
  button.disabled = false;
  if (!result.ok) {
    $('#connectErr').innerHTML = `<p class="err">${esc(result.error)}</p>`;
    return;
  }
  toast(result.company ? `Connected. The dashboard is showing ${result.company}.` : 'Connected.');
  // The server has opened the dashboard in the browser by now.
  lastDrawn = '';
  refresh(true);
}

async function save() {
  const url = $('#url').value.trim();
  const key = $('#key').value.trim();
  const button = $('#save');
  button.disabled = true;
  if ((url && url !== state.settings.dashboardUrl) || key) {
    const check = await api('/api/connect', { dashboardUrl: url || state.settings.dashboardUrl, key });
    if (!check.ok) {
      button.disabled = false;
      return toast(check.error, true);
    }
  }
  const saved = await api('/api/settings', {
    tallyHost: $('#host').value,
    tallyPort: Number($('#port').value),
    intervalMinutes: Number($('#interval').value),
    autoSync: $('#auto').checked,
    reverseSync: $('#reverse').checked,
    zipSync: $('#zip').checked,
    delayMs: Number($('#delay').value),
    backup: $('#backup').checked,
    backupDrive: $('#drive').value,
  });
  button.disabled = false;
  use(saved, 'Saved.');
}

async function addCompanies(names) {
  if (!names.length) return toast('Tick the companies to add.', true);
  const before = state.settings.companies[0]?.name;
  const ok = use(await api('/api/companies/add', { names }));
  if (!ok) return;
  closeModal();
  const now = state.settings.companies[0]?.name;
  toast(now !== before ? `Added. The dashboard reads ${now} from the next sync.` : 'Added.');
}

async function removeCompanies(names) {
  const first = state.settings.companies[0]?.name;
  const losing = names.some((n) => same(n, first));
  const what = names.length === 1 ? names[0] : `${names.length} companies`;
  const extra = losing ? `\n\nThe dashboard reads ${first}. Afterwards it reads ${state.settings.companies.find((c) => !names.some((n) => same(n, c.name)))?.name ?? 'the company that is active in TallyPrime'}.` : '';
  if (!confirm(`Remove ${what} from this list? Nothing is deleted in TallyPrime or in the dashboard.${extra}`)) return;
  for (const n of names) selected.delete(n);
  use(await api('/api/companies/remove', { names }), 'Removed.');
}

async function choosePath(name, button) {
  button.disabled = true;
  toast('Choose the folder in the window that opened (it may be behind this one).');
  const result = await api('/api/companies/path', { name });
  button.disabled = false;
  if (result.cancelled) return;
  use(result, result.warning ? '' : `Path saved for ${name}.`);
  if (result.ok && result.warning) toast(result.warning, true);
}

async function backUp(name, button) {
  if (button) button.disabled = true;
  toast(name ? `Backing up ${name}...` : 'Backing up...');
  refresh(true);
  const result = await api('/api/backup', name ? { name } : {});
  use(result, 'Backup done.');
}

document.addEventListener('click', async (event) => {
  if (event.target.matches('[data-close-bg]')) return closeModal();
  const target = event.target.closest('button');
  if (filterOpen && !target?.closest('.menu') && target?.id !== 'filter') {
    filterOpen = false;
    draw(true);
  }
  if (!target) return;
  const d = target.dataset;
  if (d.page) return go(d.page);
  if (d.close !== undefined) return closeModal();
  if (d.filter) {
    filter = d.filter;
    filterOpen = false;
    return draw(true);
  }
  if (d.add) return addCompanies([d.add]);
  if (d.remove) return removeCompanies([d.remove]);
  if (d.primary) {
    if (!confirm(`Let the dashboard read ${d.primary} from the next sync? It shows one company's books for each connection key.`)) return;
    return use(await api('/api/companies/primary', { name: d.primary }), `The dashboard reads ${d.primary} from the next sync.`);
  }
  if (d.path) return choosePath(d.path, target);
  if (d.backup) return backUp(d.backup, target);
  if (d.open !== undefined) return api('/api/backup/open', d.open ? { name: d.open } : {});
  switch (target.id) {
    case 'filter':
      filterOpen = !filterOpen;
      return draw(true);
    case 'syncNow':
      return syncNow(target);
    case 'openDashboard':
      if (!linked()) return openModal('connect');
      return api('/api/open-dashboard', {});
    case 'addCompanies':
      if (state.tally.reachable !== true) return openModal('connect');
      return openModal('add');
    case 'removeSelected':
      return removeCompanies([...selected]);
    case 'modalAdd':
      return addCompanies([...document.querySelectorAll('[data-pick]:checked:not(:disabled)')].map((b) => b.dataset.pick));
    case 'modalRefresh':
    case 'modalRefreshList': {
      target.disabled = true;
      await api('/api/refresh', {});
      await refresh(true);
      target.disabled = false;
      if (target.id === 'modalRefresh' && linked()) {
        closeModal();
        toast('Your Tally is connected.');
      } else if (target.id === 'modalRefresh') toast('Still not connected. Check the steps above.', true);
      return;
    }
    case 'backupAll':
      return backUp('', target);
    case 'connect':
      return connect();
    case 'toggleKey':
      useKey = !useKey;
      lastDrawn = '';
      return draw(true);
    case 'save':
      return save();
    case 'refresh':
      target.classList.add('spin');
      await api('/api/refresh', {});
      target.classList.remove('spin');
      return refresh(true);
    case 'logout':
      if (confirm('Disconnect this PC from the dashboard? Nothing is deleted. You can connect again with the key.')) {
        await api('/api/logout', {});
        page = 'companies';
        refresh(true);
      }
      return;
  }
});

document.addEventListener('change', (event) => {
  const box = event.target;
  if (box.dataset.tick) {
    if (box.checked) selected.add(box.dataset.tick);
    else selected.delete(box.dataset.tick);
    return draw(true);
  }
  if (box.id === 'tickAll') {
    selected.clear();
    if (box.checked) for (const c of state.settings.companies) selected.add(c.name);
    return draw(true);
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (modal) closeModal();
    if (filterOpen) {
      filterOpen = false;
      draw(true);
    }
  }
  if (event.key === 'Enter' && ['key', 'username', 'password'].includes(event.target.id) && $('#connect')) connect();
});

await refresh(true);
setInterval(refresh, 2000);
