import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, Users } from 'lucide-react';
import { MENU } from '../menu.js';
import { navigate } from '../lib.js';
import { useAuth } from '../auth.jsx';
import { routeKeys } from '../../../server/shared/permissions.js';

const CLIENTS_ITEM = { id: 'admin/clients', label: 'Clients', icon: Users };
// Below this width the menu is a drawer, opened from the top bar.
const isDrawer = () => window.matchMedia('(max-width: 1100px)').matches;

/** Only what this person may open; a group with nothing left in it goes too. */
function useMenu() {
  const { user, can, access } = useAuth();
  return useMemo(() => {
    const open = (id) => routeKeys(id)?.some(can) ?? true;
    const allowed = MENU.map((item) => (item.children ? { ...item, children: item.children.filter((c) => open(c.id)) } : item)).filter(
      (item) => (item.children ? item.children.length > 0 : open(item.id)),
    );
    const list = access.type === 'provider' ? allowed.filter((item) => item.id === 'dashboard').map((item) => ({ ...item, label: 'Overview' })) : allowed;
    return user?.canManageClients ? [...list, CLIENTS_ITEM] : list;
  }, [user?.canManageClients, access]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** The menu: a row of tabs with drop-down panels; on a tablet or phone a drawer. */
export default function MainNav({ route, open: drawerOpen }) {
  const menu = useMenu();
  const parentOf = (r) => menu.find((m) => m.children?.some((c) => c.id === r))?.id ?? null;
  const [open, setOpen] = useState(null);
  const ref = useRef(null);

  // Going somewhere closes a drop-down; the drawer shows the group the page belongs to.
  useEffect(() => setOpen(isDrawer() ? parentOf(route) : null), [route, drawerOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || isDrawer()) return undefined;
    const away = (e) => !ref.current?.contains(e.target) && setOpen(null);
    const key = (e) => {
      if (e.key !== 'Escape') return;
      ref.current?.querySelector('[aria-expanded="true"]')?.focus();
      setOpen(null);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  function go(id) {
    setOpen(null);
    navigate(id);
  }

  return (
    <nav className={`mainnav${drawerOpen ? ' open' : ''}`} ref={ref} aria-label="Main">
      {menu.map((item) => {
        const Icon = item.icon;
        const expanded = open === item.id;
        const active = route === item.id || route.startsWith(`${item.id}/`);
        return (
          <div key={item.id} className="mn-group">
            <button
              type="button"
              className={`mn-item${active ? ' active' : ''}`}
              onClick={() => (item.children ? setOpen(expanded ? null : item.id) : go(item.id))}
              aria-expanded={item.children ? expanded : undefined}
              aria-current={active && !item.children ? 'page' : undefined}
            >
              <Icon size={17} strokeWidth={2} aria-hidden="true" />
              {item.label}
              {item.children && <ChevronDown size={14} className="mn-chev" aria-hidden="true" />}
            </button>
            {item.children && expanded && (
              <div className={`mn-panel${item.children.length > 6 ? ' cols' : ''}`}>
                {item.children.map((child) => {
                  const ChildIcon = child.icon ?? Icon;
                  return (
                    <button
                      type="button"
                      key={child.id}
                      className={route === child.id ? 'active' : ''}
                      aria-current={route === child.id ? 'page' : undefined}
                      onClick={() => go(child.id)}
                    >
                      <span className="mn-ico">
                        <ChildIcon size={16} aria-hidden="true" />
                      </span>
                      {child.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}

/** "Search": every page by name, from anywhere with Ctrl K. */
export function CommandSearch() {
  const menu = useMenu();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const opener = useRef(null);

  useEffect(() => {
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(true);
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);

  const pages = useMemo(
    () => menu.flatMap((m) => (m.children ? m.children.map((c) => ({ ...c, icon: c.icon ?? m.icon, group: m.label })) : [{ ...m, group: '' }])),
    [menu],
  );
  const q = query.trim().toLowerCase();
  const found = pages.filter((p) => !q || `${p.group} ${p.label}`.toLowerCase().includes(q));

  function close() {
    setOpen(false);
    setQuery('');
    setAt(0);
    opener.current?.focus();
  }

  function onKey(e) {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (found.length) setAt((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length);
    } else if (e.key === 'Enter' && found[at]) {
      navigate(found[at].id);
      close();
    } else if (e.key === 'Tab') e.preventDefault(); // the arrow keys move in the list; focus stays in the field
  }

  return (
    <>
      <button type="button" className="tb-search" ref={opener} onClick={() => setOpen(true)} aria-label="Search pages">
        <Search size={16} />
        <span className="tb-txt">Search</span>
        <kbd>Ctrl K</kbd>
      </button>
      {open && (
        <div className="cmd-overlay" onPointerDown={(e) => e.target === e.currentTarget && close()}>
          <div className="cmd" role="dialog" aria-modal="true" aria-label="Search pages">
            <label>
              <Search size={18} />
              <input
                autoFocus
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setAt(0);
                }}
                onKeyDown={onKey}
                placeholder="Go to a page"
                aria-label="Go to a page"
                role="combobox"
                aria-expanded="true"
                aria-controls="cmd-list"
                aria-activedescendant={found[at] ? `cmd-${at}` : undefined}
              />
            </label>
            <ul id="cmd-list" role="listbox">
              {found.map((p, i) => {
                const Icon = p.icon;
                return (
                  <li
                    key={p.id}
                    id={`cmd-${i}`}
                    role="option"
                    aria-selected={i === at}
                    ref={(el) => i === at && el?.scrollIntoView({ block: 'nearest' })}
                    onPointerMove={() => i !== at && setAt(i)}
                    onClick={() => {
                      navigate(p.id);
                      close();
                    }}
                  >
                    <Icon size={17} aria-hidden="true" />
                    {p.label}
                    <small>{p.group}</small>
                  </li>
                );
              })}
              {!found.length && <li className="none">No page is called “{query}”.</li>}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
