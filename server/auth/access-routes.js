// The "Users Permission" tab, the Tally group assignments and the admin's own customer groups (/api/access).
// Who the users are is a matter for the sign-in (auth/team.js); this is about the books being shown.

import express from 'express';
import { describeAccess } from './access.js';
import { allRoles, assignments, customGroups, removeGroup, saveAssignments, saveGroup, saveRole } from './access-store.js';

const route = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const isDebtor = (l) => /debtor/i.test(l.primary) || /debtor/i.test(l.parent);

export function mountAccessRoutes(app, { getSnapshot }) {
  app.get('/api/access/me', (req, res) => res.json(describeAccess(req.access)));

  const router = express.Router();
  // The guard has already turned restricted users away from everything here; this keeps it so if that ever changes.
  router.use((req, res, next) => (req.access.full || req.access.type === 'support' ? next() : res.status(403).json({ error: 'Only the admin can do this.', noAccess: true })));

  router.get('/config', (_req, res) => {
    const snapshot = getSnapshot();
    const debtors = (snapshot?.ledgers ?? []).filter(isDebtor);
    const customers = [...new Set([...debtors.map((l) => l.name), ...(snapshot?.receivables ?? []).map((b) => b.party)])].sort((a, b) => a.localeCompare(b));
    const tallyGroups = [...new Set(debtors.map((l) => l.parent || l.primary).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    res.json({
      roles: allRoles(),
      groups: customGroups(),
      assignments: assignments(),
      tallyGroups: tallyGroups.length ? tallyGroups : ['Sundry Debtors'],
      customers,
    });
  });

  router.put('/roles/:type', route(async (req, res) => res.json(await saveRole(req.params.type, req.body ?? {}))));

  router.put('/assignments', route(async (req, res) => res.json({ assignments: await saveAssignments(req.body?.assignments) })));

  router.post('/groups', route(async (req, res) => res.status(201).json(await saveGroup(null, req.body ?? {}))));
  router.put('/groups/:id', route(async (req, res) => {
    const group = await saveGroup(req.params.id, req.body ?? {});
    if (!group) return res.status(404).json({ error: 'Group not found' });
    res.json(group);
  }));
  router.delete('/groups/:id', route(async (req, res) => {
    if (!(await removeGroup(req.params.id))) return res.status(404).json({ error: 'Group not found' });
    res.json({ ok: true });
  }));

  app.use('/api/access', router);
}
