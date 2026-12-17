// The Tally Connector window. It only talks to the little server inside the connector (agent.js).

const $ = (selector) => document.querySelector(selector);
const token = $('meta[name="ui-token"]').content;

const icons = {
  building: '<path d="M3 21h18M5 21V5l8-2v18M13 9h6v12M8 9h2M8 13h2M8 17h2"/>',
  settings:
    '<path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"/>',
  support: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="4"/><path d="M4.9 4.9l4.3 4.3M14.8 9.2l4.3-4.3M14.8 14.8l4.3 4.3M9.2 14.8l-4.3 4.3"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  off: '<path d="M2 2l20 20M8.5 16.5a5 5 0 0 1 7 0M2 8.8a15 15 0 0 1 4.2-2.6M10.7 5.1A15 15 0 0 1 22 8.8M5 12.9a10 10 0 0 1 5.2-2.7M13.9 10.3A10 10 0 0 1 19 12.9M12 20h.01"/>',
  on: '<path d="M5 12.6a11 11 0 0 1 14 0M1.4 9a16 16 0 0 1 21.2 0M8.5 16.1a6 6 0 0 1 7 0M12 20h.01"/>',
};
const icon = (name) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`;
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let state = null;
let page = ['settings', 'support'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'companies';
let lastDrawn = '';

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
  toastTimer = setTimeout(() => (el.className = 'toast'), bad ? 6000 : 2800);
}

function when(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  const day = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  return `${day} ${d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`;
}
const clock = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// ------------------------------------------------------------------ status

/** One sentence each for "is it working", and if not, why. */
function health(s) {
  if (!s.configured) return { ok: false, reason: 'Connect this PC to your dashboard to start syncing.' };
  if (s.tally.reachable === false) return { ok: false, reason: s.tally.error || 'TallyPrime is not answering.' };
  if (s.dashboard.status === 'error') return { ok: false, reason: s.dashboard.error };
  if (s.dashboard.status !== 'connected' || s.tally.reachable === null) return { ok: false, reason: 'Connecting...', wait: true };
  if (s.server.lastError && !s.server.connected && !s.server.lastSyncAt) return { ok: false, reason: `The dashboard could not read TallyPrime yet: ${s.server.lastError}` };
  const every = s.settings.autoSync ? `The dashboard reads TallyPrime every ${s.settings.intervalMinutes} minute${s.settings.intervalMinutes === 1 ? '' : 's'}.` : 'Auto Sync is off: the dashboard reads TallyPrime only when you press "Manually Sync Now".';
  return { ok: true, reason: `Linked to your dashboard at ${s.settings.dashboardUrl}. ${every}` };
}

// ------------------------------------------------------------------- pages

function companiesPage(s) {
  const h = health(s);
  const hero = `<h1 class="hero">Your TallyPrime is <span class="${h.ok ? 'ok' : 'bad'}">${h.ok ? 'Connected' : h.wait ? 'Connecting' : 'Disconnected'}</span></h1>
    <p class="reason ${h.ok || h.wait ? '' : 'bad'}">${esc(h.reason)}</p>`;

  if (!s.configured) return hero + connectCard();

  const list = s.tally.companies;
  const target = s.server.company;
  const rows = list
    .map((c, i) => {
      const synced = target ? c.name === target : i === 0;
      let pill;
      if (!synced) pill = `<span class="pill idle" title="The dashboard reads one company: ${esc(target ?? list[0]?.name)}.">Not synced</span>`;
      else if (h.ok && s.server.lastSyncAt) pill = `<span class="pill ok">${icon('on')} Connected</span>`;
      else if (h.ok) pill = `<span class="pill wait">${icon('refresh')} Waiting for first sync</span>`;
      else pill = `<span class="pill bad" title="${esc(h.reason)}">${icon('off')} Disconnected</span>`;
      const ledgers = c.ledgers == null ? '-' : c.ledgers.toLocaleString('en-IN');
      return `<div class="tr row">
        <div><div class="co-name">${esc(c.name)}</div>${c.gstin ? `<div class="co-sub">${esc(c.gstin)}</div>` : ''}</div>
        <div>${synced ? esc(when(s.server.lastSyncAt)) : '-'}</div>
        <div>${pill}</div>
        <div>${ledgers}</div>
        <div>${synced ? '<button class="btn small" data-act="sync">Sync now</button>' : '-'}</div>
      </div>`;
    })
    .join('');
  const empty = `<div class="empty">${
    s.tally.reachable === false
      ? 'No company to show yet: TallyPrime is not answering. Open TallyPrime, load your company and switch its server on (see Support).'
      : 'No company is open in TallyPrime. Open your company there and it will appear here.'
  }</div>`;

  return `${hero}
    <div class="head-row"><h2>My Companies <button class="icon-btn" id="refresh" title="Look again" aria-label="Look again">${icon('refresh')}</button></h2></div>
    <div class="card table">
      <div class="tr th"><div>Company Name</div><div>Last synced</div><div>Status</div><div>Ledgers</div><div>Action</div></div>
      ${rows || empty}
    </div>
    <div class="below"><button class="btn outline" data-act="sync">Manually Sync Now</button></div>`;
}

function connectCard() {
  return `<div class="card connect">
    <h3>Connect to your dashboard</h3>
    <p>On the dashboard's server, the start-up message (or the file <b>connector-key.txt</b> in its data folder) shows its address and a connection key. Type them here, once.</p>
    <div id="connectErr"></div>
    <div class="field"><label for="url">Dashboard address</label><input id="url" type="text" placeholder="http://192.168.1.10:4000" autocomplete="off" spellcheck="false" /></div>
    <div class="field"><label for="key">Connection key</label><input id="key" type="text" placeholder="XXXX-XXXX-XXXX-XXXX" autocomplete="off" spellcheck="false" /></div>
    <div class="save-row"><button class="btn" id="connect">Connect</button></div>
  </div>`;
}

function toggle(id, label, on, help) {
  return `<div class="tg-row"><div class="tg"><span class="tg-label">${label}</span><span class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} /><span></span></span></div><div class="tg-help">${help}</div></div>`;
}

function settingsPage(s) {
  const c = s.settings;
  return `<div class="card panel">
      <h3>Dashboard</h3>
      <div class="grid">
        <div class="field wide"><label for="url">Address</label><input id="url" type="text" value="${esc(c.dashboardUrl)}" placeholder="http://192.168.1.10:4000" spellcheck="false" /></div>
        <div class="field wide"><label for="key">Connection key</label><input id="key" type="password" value="" placeholder="${s.hasKey ? 'saved: type a new key to change it' : 'XXXX-XXXX-XXXX-XXXX'}" autocomplete="off" /></div>
      </div>
    </div>
    <div class="card panel">
      <h3>TallyPrime on this PC</h3>
      <div class="grid">
        <div class="field"><label for="host">IP:</label><input id="host" type="text" value="${esc(c.tallyHost)}" spellcheck="false" /></div>
        <div class="field"><label for="port">PORT:</label><input id="port" type="number" min="1" max="65535" value="${esc(c.tallyPort)}" /></div>
      </div>
      <p class="live" id="tallyLive"></p>
    </div>
    <div class="card panel">
      <h3>Sync</h3>
      <div class="grid">
        <div class="field"><label for="interval">Sync Interval (m):</label><input id="interval" type="number" min="1" max="1440" value="${esc(c.intervalMinutes)}" /></div>
        <div></div>
        ${toggle('auto', 'Auto Sync:', c.autoSync, 'The dashboard reads TallyPrime by itself on this timer. Off: only "Manually Sync Now".')}
        ${toggle('reverse', 'Reverse Sync:', c.reverseSync, 'Lets the dashboard write what you create there (invoices, receipts, ledgers ...) into TallyPrime. Off: read only.')}
      </div>
    </div>
    <div class="save-row"><button class="btn" id="save">Save</button></div>`;
}

function supportPage(s) {
  const h = health(s);
  const row = (good, text) => `<li><span class="dot ${good === null ? 'wait' : good ? 'ok' : 'bad'}">${good === null ? '' : good ? '&#10003;' : '!'}</span><div>${text}</div></li>`;
  const last = s.server.lastSyncAt ? `Last sync: ${esc(when(s.server.lastSyncAt))}` : 'Not synced yet';
  return `<h1 class="hero">Support</h1>
    <div class="card panel">
      <h3>Is everything working?</h3>
      <ul class="checks">
        ${row(s.tally.reachable, s.tally.reachable === false ? esc(s.tally.error) : `TallyPrime answers at ${esc(s.tallyUrl)}`)}
        ${row(s.configured ? s.dashboard.status === 'connected' : false, s.dashboard.status === 'connected' ? `Connected to the dashboard at ${esc(s.settings.dashboardUrl)}` : esc(s.dashboard.error || 'Not connected to the dashboard yet'))}
        ${row(h.ok ? Boolean(s.server.lastSyncAt) : null, last)}
      </ul>
    </div>
    <div class="card panel">
      <h3>If TallyPrime is not answering</h3>
      <ol class="steps">
        <li>Open TallyPrime and load your company.</li>
        <li>Press <b>F1 (Help) &gt; Settings &gt; Connectivity &gt; Client/Server configuration</b>.</li>
        <li>Set <b>TallyPrime acts as</b> to <b>Both</b> and <b>Port</b> to <b>9000</b>, then save. (Tally.ERP 9: Gateway of Tally &gt; F12 &gt; Advanced Configuration.)</li>
        <li>Open <b>http://localhost:9000</b> in a browser. It should say "TallyPrime Server is Running".</li>
        <li>Come back here and press the refresh icon on My Companies.</li>
      </ol>
    </div>
    <div class="card panel">
      <h3>Recent activity</h3>
      <ul class="log">${s.activity.map((a) => `<li><time>${esc(clock(a.at))}</time><span class="${a.level === 'warn' ? 'warn' : ''}">${esc(a.text)}</span></li>`).join('') || '<li>Nothing yet.</li>'}</ul>
    </div>`;
}

// ----------------------------------------------------------------- drawing

const PAGES = { companies: ['My Companies', 'building'], settings: ['Settings', 'settings'], support: ['Support', 'support'] };

function drawChrome() {
  $('#nav').innerHTML = Object.entries(PAGES)
    .map(([id, [label, ic]]) => `<button class="nav-item${id === page ? ' active' : ''}" data-page="${id}">${icon(ic)}<span class="nav-text">${label}</span></button>`)
    .join('');
  $('#version').innerHTML = `${icon('info')}<span class="foot-text">v${esc(state.version)}</span>`;
  $('#logout').innerHTML = `${icon('logout')}<span class="foot-text">Logout</span>`;
  $('#logout').hidden = !state.hasKey;
  $('#brandSub').textContent = state.configured ? state.settings.dashboardUrl.replace(/^https?:\/\//, '') : 'Not connected';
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
  const typing = document.activeElement?.tagName === 'INPUT' && $('main').contains(document.activeElement);
  const body = page === 'settings' ? 'settings' : JSON.stringify([page, state]);
  if (page === 'settings') {
    if (force || lastDrawn !== 'settings') {
      $('#main').innerHTML = settingsPage(state);
      lastDrawn = 'settings';
    }
    drawLive();
    return;
  }
  if (!force && (typing || body === lastDrawn)) return;
  $('#main').innerHTML = page === 'support' ? supportPage(state) : companiesPage(state);
  lastDrawn = body;
}

async function refresh(force = false) {
  const next = await api('/api/state');
  if (next.error) return;
  state = next;
  draw(force);
}

function go(next) {
  page = next;
  lastDrawn = '';
  draw(true);
}

// ----------------------------------------------------------------- actions

async function syncNow(button) {
  button.disabled = true;
  const result = await api('/api/sync', {});
  button.disabled = false;
  toast(result.ok ? 'Synced with the dashboard.' : result.error || 'Could not sync.', !result.ok);
  refresh(true);
}

async function connect() {
  const button = $('#connect');
  button.disabled = true;
  const result = await api('/api/connect', { dashboardUrl: $('#url').value, key: $('#key').value });
  button.disabled = false;
  if (!result.ok) {
    $('#connectErr').innerHTML = `<p class="err">${esc(result.error)}</p>`;
    return;
  }
  toast(result.company ? `Connected. The dashboard is showing ${result.company}.` : 'Connected.');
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
  });
  button.disabled = false;
  if (saved.error) return toast(saved.error, true);
  toast('Saved.');
  state = saved.state;
  draw(true);
}

document.addEventListener('click', async (event) => {
  const target = event.target.closest('button');
  if (!target) return;
  if (target.dataset.page) return go(target.dataset.page);
  if (target.dataset.act === 'sync') return syncNow(target);
  if (target.id === 'connect') return connect();
  if (target.id === 'save') return save();
  if (target.id === 'refresh') {
    target.classList.add('spin');
    await api('/api/refresh', {});
    target.classList.remove('spin');
    return refresh(true);
  }
  if (target.id === 'logout' && confirm('Disconnect this PC from the dashboard? Nothing is deleted. You can connect again with the key.')) {
    await api('/api/logout', {});
    page = 'companies';
    refresh(true);
  }
  if (target.id === 'collapse') $('#app').classList.toggle('collapsed');
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target.id === 'key' && $('#connect')) connect();
});

await refresh(true);
setInterval(refresh, 2000);
