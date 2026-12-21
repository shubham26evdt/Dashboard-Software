// The "Users" tab (/api/team): who can sign in to a dashboard. The admin adds users, chooses their access type,
// signs them out or removes them. What an access type allows is set on the "Users Permission" tab (access-routes.js).

import express from 'express';

const route = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function teamRouter(accounts, { listening }) {
  const router = express.Router();

  router.use((req, res, next) =>
    req.signedIn && accounts.canManageUsers(req.signedIn.account) ? next() : res.status(403).json({ error: 'Only the admin can manage users.', noAccess: true }),
  );
  router.use(express.json({ limit: '20kb' }));

  const isProvider = (req) => req.signedIn.account.role === 'superadmin';
  const NOT_YOURS = 'Users are managed by the admin of this dashboard.';

  function view(a, req) {
    const me = req.signedIn.account;
    const self = a.id === me.id;
    const isSuper = isProvider(req);
    return {
      id: a.id,
      email: a.username,
      name: a.role === 'superadmin' ? 'Super admin' : a.name,
      role: a.role,
      access: a.role === 'user' ? a.access : 'admin',
      status: a.mustChange ? 'Pending' : 'Confirmed',
      active: a.role === 'admin' || a.role === 'superadmin' ? true : a.active,
      devices: accounts.devicesOf(a.id, listening()),
      self,
      // The super admin only helps the business's own account back in; its staff are the admin's to manage.
      canEdit: isSuper ? a.role === 'admin' : a.role === 'user' && !self,
      canDelete: !isSuper && a.role === 'user' && !self,
      canSignOut: self || (isSuper ? a.role === 'admin' : a.role === 'user'),
    };
  }

  /** The account a request names, if this person may act on it. */
  function target(req) {
    const user = accounts.getUser(req.params.id);
    if (user) return user;
    const business = accounts.adminAccount();
    if (business?.id === req.params.id) return business;
    return null;
  }

  async function list(req) {
    const until = await accounts.supportUntil();
    const provider = isProvider(req);
    // Without support access the super admin gets the number of users, not who they are.
    const rows = [accounts.adminAccount(), ...(provider && !until ? [] : accounts.listUsers())];
    const limit = await accounts.slotLimit();
    return {
      users: rows.filter(Boolean).map((a) => view(a, req)),
      slots: { used: accounts.listUsers().length, limit },
      canSetSlots: provider,
      canInvite: !provider,
      // Only there when there is a super admin to let in.
      support: accounts.superAccount() ? { until, hours: accounts.SUPPORT_HOURS } : null,
      passwordResetAt: await accounts.resetNotice(),
    };
  }

  router.get('/', route(async (req, res) => res.json(await list(req))));

  router.put('/support', route(async (req, res) => {
    if (isProvider(req)) return res.status(403).json({ error: 'Only the admin can allow support access.' });
    await accounts.setSupport(req.body?.on === true);
    res.json((await list(req)).support);
  }));

  router.post('/reset-seen', route(async (req, res) => {
    if (!isProvider(req)) await accounts.clearResetNotice();
    res.json({ ok: true });
  }));

  router.post('/users', route(async (req, res) => {
    if (isProvider(req)) return res.status(403).json({ error: NOT_YOURS });
    const user = await accounts.createUser(req.body ?? {});
    res.status(201).json(view(user, req));
  }));

  router.patch('/users/:id', route(async (req, res) => {
    const account = target(req);
    if (!account) return res.status(404).json({ error: 'That user no longer exists.' });
    const row = view(account, req);
    if (!row.canEdit) return res.status(403).json({ error: 'You cannot change this account here.' });
    const body = req.body ?? {};
    if (account.role === 'user') return res.json(view(await accounts.updateUser(account.id, body), req));
    // The business's own account: the super admin can only give it a new password.
    if (!body.password) return res.status(400).json({ error: 'Type a new password.' });
    await accounts.resetAdminPassword(body.password);
    res.json(view(accounts.getAccount(account.id), req));
  }));

  router.delete('/users/:id', route(async (req, res) => {
    const account = target(req);
    if (!account || !view(account, req).canDelete) return res.status(404).json({ error: 'That user cannot be removed.' });
    await accounts.removeUser(account.id);
    res.json({ ok: true });
  }));

  /** Signs an account out everywhere (your own: everywhere except here). */
  router.post('/users/:id/logout', route(async (req, res) => {
    const account = target(req) ?? (req.params.id === req.signedIn.account.id ? req.signedIn.account : null);
    if (!account || !view(account, req).canSignOut) return res.status(404).json({ error: 'That user cannot be signed out from here.' });
    await accounts.endSessionsOf(account.id, account.id === req.signedIn.account.id ? req.signedIn.session.hash : '');
    res.json({ ok: true });
  }));

  router.put('/slots', route(async (req, res) => {
    if (req.signedIn.account.role !== 'superadmin') return res.status(403).json({ error: 'Only the super admin can change the number of user slots.' });
    await accounts.setSlotLimit(req.body?.limit);
    res.json((await list(req)).slots);
  }));

  return router;
}
