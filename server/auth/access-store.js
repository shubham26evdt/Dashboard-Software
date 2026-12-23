// What the access types may do, the Tally groups users are assigned to, and the admin's own groups of customers.
// These belong to the books being shown, so each client's dashboard keeps its own. Kept in memory and written
// through to Postgres.

import crypto from 'node:crypto';
import '../store/db.js'; // creates the tables
import { InvalidInput } from '../store/db.js';
import { query } from '../store/pg.js';
import { EDITABLE_TYPES, FEATURE_KEYS, SWITCHES, defaultRole } from '../shared/permissions.js';

const cache = new Map((await query('SELECT key, value FROM access_config')).rows.map((r) => [r.key, r.value]));

async function put(key, value) {
  await query('INSERT INTO access_config (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
  cache.set(key, value);
}

const text = (value, what, max = 100) => {
  const s = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!s || s.length > max) throw new InvalidInput(`${what} is needed (up to ${max} characters).`);
  return s;
};

// ------------------------------------------------------------ permissions

/** An access type as it is now: the defaults with the admin's changes over them. */
export function roleConfig(type) {
  const base = defaultRole(type);
  const saved = cache.get(`role:${type}`) ?? {};
  return { switches: { ...base.switches, ...saved.switches }, can: { ...base.can, ...saved.can } };
}

export const allRoles = () => Object.fromEntries(EDITABLE_TYPES.map((type) => [type, roleConfig(type)]));

/** `changes`: { can: { key: bool }, switches: { id: bool } }; only what is given is changed. */
export async function saveRole(type, changes = {}) {
  if (!EDITABLE_TYPES.includes(type)) throw new InvalidInput('The permissions of that access type cannot be changed.');
  const saved = cache.get(`role:${type}`) ?? {};
  const can = { ...saved.can };
  const switches = { ...saved.switches };
  for (const [key, value] of Object.entries(changes.can ?? {})) if (FEATURE_KEYS.has(key)) can[key] = value === true;
  for (const [key, value] of Object.entries(changes.switches ?? {})) if (SWITCHES.some((s) => s.id === key)) switches[key] = value === true;
  await put(`role:${type}`, { can, switches });
  return roleConfig(type);
}

// ----------------------------------------------------------------- groups

/** The admin's own groups: [{ id, name, parties: [], organization, ownerId, members: [], weeklyReport }]. `parties` are customers. */
export const customGroups = () => cache.get('groups') ?? [];

function cleanParties(parties) {
  if (!Array.isArray(parties) || parties.length > 5000) throw new InvalidInput('Choose the customers of the group.');
  return [...new Set(parties.map((p) => String(p).trim()).filter(Boolean))];
}

export async function saveGroup(id, { name, parties, organization, ownerId, members, weeklyReport }) {
  const list = customGroups();
  const existing = id ? list.find((g) => g.id === id) : null;
  if (id && !existing) return null;
  if (!existing && list.length >= 200) throw new InvalidInput('There are too many groups already.');
  const owner = String(ownerId ?? existing?.ownerId ?? '');
  const userIds = members ?? existing?.members ?? [];
  const next = {
    id: existing?.id ?? `g-${crypto.randomBytes(5).toString('hex')}`,
    name: text(name ?? existing?.name, 'A group name', 80),
    parties: cleanParties(parties ?? existing?.parties ?? []),
    organization: text(organization ?? existing?.organization, 'An organization', 200),
    ownerId: text(owner, 'A group owner', 60),
    members: [...new Set((Array.isArray(userIds) ? userIds : []).map(String))].filter((u) => u !== owner).slice(0, 500),
    weeklyReport: (weeklyReport ?? existing?.weeklyReport) === true,
  };
  if (list.some((g) => g.id !== next.id && g.name.toLowerCase() === next.name.toLowerCase())) throw new InvalidInput('A group with that name already exists.');
  await put('groups', existing ? list.map((g) => (g.id === next.id ? next : g)) : [...list, next]);
  return next;
}

export async function removeGroup(id) {
  if (!customGroups().some((g) => g.id === id)) return false;
  await put('groups', customGroups().filter((g) => g.id !== id));
  await put('assignments', assignments().filter((a) => !(a.kind === 'custom' && a.group === id)));
  return true;
}

// ------------------------------------------------------------ assignments

/** Which users see which customers: [{ kind: 'tally' | 'custom', group, userIds: [] }]. `group` is a Tally group name or a custom group's id. */
export const assignments = () => cache.get('assignments') ?? [];

export async function saveAssignments(list) {
  if (!Array.isArray(list) || list.length > 500) throw new InvalidInput('That is not a list of groups and users.');
  const seen = new Set();
  const next = list.map((row) => {
    const kind = row?.kind === 'custom' ? 'custom' : 'tally';
    const group = text(row?.group, 'A Tally group', 200);
    if (kind === 'custom' && !customGroups().some((g) => g.id === group)) throw new InvalidInput('One of the chosen groups no longer exists. Reload the page.');
    const key = `${kind}|${group.toLowerCase()}`;
    if (seen.has(key)) throw new InvalidInput('The same group is listed twice. Put all its users on one line.');
    seen.add(key);
    const userIds = [...new Set((Array.isArray(row?.userIds) ? row.userIds : []).map(String))].slice(0, 500);
    return { kind, group, userIds };
  });
  await put('assignments', next);
  return next;
}
