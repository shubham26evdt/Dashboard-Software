import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, RefreshCw, Search, Users } from 'lucide-react';
import { MENU } from '../menu.js';
import { navigate, timeAgo, triggerSync, useNow } from '../lib.js';
import { useAuth } from '../auth.jsx';
import { routeKeys } from '../../../server/shared/permissions.js';

// The narrow icon-only rail; on a phone the menu is a full drawer instead.
const isCollapsed = () => window.matchMedia('(min-width: 641px) and (max-width: 1000px)').matches;
const CLIENTS_ITEM = { id: 'admin/clients', label: 'Clients', icon: Users };

export default function Sidebar({ route, status, onStatus, open: drawerOpen }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(() => {
    const parent = MENU.find((m) => m.children?.some((c) => c.id === route));
    return parent ? { [parent.id]: true } : {};
  });

  // Going to a page from a link, or from another page, opens the group it belongs to.
  useEffect(() => {
    const parent = MENU.find((m) => m.children?.some((c) => c.id === route));
    if (parent) setOpen((o) => (o[parent.id] ? o : { ...o, [parent.id]: true }));
  }, [route]);

  const { user, can, access } = useAuth();
  // Only what this person may open; a group with nothing left in it goes too.
  const menu = useMemo(() => {
    const open = (id) => routeKeys(id)?.some(can) ?? true;
    const allowed = MENU.map((item) => (item.children ? { ...item, children: item.children.filter((c) => open(c.id)) } : item)).filter(
      (item) => (item.children ? item.children.length > 0 : open(item.id)),
    );
    const list = access.type === 'provider' ? allowed.filter((item) => item.id === 'dashboard').map((item) => ({ ...item, label: 'Overview' })) : allowed;
    return user?.canManageClients ? [...list, CLIENTS_ITEM] : list;
  }, [user?.canManageClients, access]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = query.trim().toLowerCase();
  const items = useMemo(() => {
    if (!q) return menu;
    return menu.map((item) => {
      if (item.label.toLowerCase().includes(q)) return item;
      const children = item.children?.filter((c) => c.label.toLowerCase().includes(q));
      return children?.length ? { ...item, children, forceOpen: true } : null;
    }).filter(Boolean);
  }, [q, menu]);

  function go(item) {
    if (item.children) {
      if (isCollapsed()) return navigate(item.children[0].id);
      setOpen((o) => ({ ...o, [item.id]: !o[item.id] }));
      return;
    }
    navigate(item.id);
  }

  function onSearchKey(e) {
    if (e.key === 'Escape') setQuery('');
    if (e.key !== 'Enter' || !items.length) return;
    const first = items[0];
    // Parents jump to their first (matching) sub-item.
    navigate(first.children ? first.children[0].id : first.id);
    setQuery('');
  }

  return (
    <aside className={`sidebar${drawerOpen ? ' open' : ''}`}>
      <label className="side-search" title="Search or jump to…">
        <Search size={15} />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKey}
          placeholder="Search or jump to…"
          aria-label="Search or jump to"
        />
      </label>

      <nav className="side-nav">
        {items.map((item) => {
          const Icon = item.icon;
          const expanded = item.forceOpen || open[item.id];
          const active =
            route === item.id ||
            (!item.children && route.startsWith(`${item.id}/`)) ||
            (item.children?.some((c) => c.id === route) && !expanded);
          return (
            <div key={item.id} className="nav-group">
              <button
                type="button"
                className={`nav-item${active ? ' active' : ''}`}
                onClick={() => go(item)}
                aria-expanded={item.children ? Boolean(expanded) : undefined}
                title={item.label}
              >
                <span className={`nav-icon${item.accent ? ` accent-${item.accent}` : ''}`}>
                  <Icon size={16} strokeWidth={2.1} />
                </span>
                <span className="nav-label">{item.label}</span>
                {item.children && <ChevronRight size={14} className={`nav-chev${expanded ? ' open' : ''}`} />}
              </button>
              {item.children && expanded && (
                <div className="nav-children">
                  {item.children.map((child) => {
                    const ChildIcon = child.icon;
                    return (
                      <button
                        type="button"
                        key={child.id}
                        className={`nav-child${route === child.id ? ' active' : ''}`}
                        onClick={() => navigate(child.id)}
                      >
                        {ChildIcon && <ChildIcon size={15} strokeWidth={2} className="nav-child-icon" />}
                        {child.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
        {!items.length && <p className="nav-empty">No menu items match “{query}”.</p>}
      </nav>

      <TallyStatusCard status={status} onStatus={onStatus} />
    </aside>
  );
}

function TallyStatusCard({ status, onStatus }) {
  const now = useNow(1000);
  const { can } = useAuth();
  const [busy, setBusy] = useState(false);
  const connected = Boolean(status?.connected);

  async function refresh() {
    setBusy(true);
    try {
      const result = await triggerSync();
      onStatus?.(result.status);
    } catch (err) {
      if (err.data?.status) onStatus?.(err.data.status);
    } finally {
      setBusy(false);
    }
  }

  let meta = 'Connecting…';
  if (connected) meta = `Synced ${timeAgo(status.lastSyncAt, now)}`;
  else if (status?.lastError) meta = status.lastSyncAt ? `Offline · last sync ${timeAgo(status.lastSyncAt, now)}` : 'Offline · retrying';

  return (
    <div className="status-card" title={status?.lastError || status?.tallyUrl || ''}>
      <span className={`status-dot ${connected ? 'on' : 'off'}`} aria-hidden="true" />
      <div className="status-text">
        <strong>TallyPrime</strong>
        <span className="status-company">{status?.company || (connected ? '—' : 'Not connected')}</span>
        <span className="status-meta">{meta}</span>
      </div>
      {can('sync.manual') && (
        <button type="button" className="status-refresh" onClick={refresh} disabled={busy} aria-label="Sync with TallyPrime now">
          <RefreshCw size={13} className={busy || status?.syncing ? 'spin' : ''} />
        </button>
      )}
    </div>
  );
}
