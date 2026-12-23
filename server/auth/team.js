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

  /** Whose users this request is about: '' for this dashboard, or a client account's id. */
  router.use((req, res, next) => {
    const { account } = req.signedIn;
    if (account.role === 'client') req.ownerId = account.id;
    else if (account.role === 'user') req.ownerId = account.ownerId;
    else {
      const viewing = accounts.canManageClients(account) ? accounts.getClient(req.get('x-workspace')) : null;
      req.ownerId = viewing?.id ?? '';
    }
    next();
  });

  /** The business's own account: the administrator here, or the client account of a client's dashboard. */
  const owner = (ownerId) => (ownerId ? accounts.getClient(ownerId) : accounts.adminAccount());

  const isProvider = (req) => req.signedIn.account.role === 'superadmin';
  const NOT_YOURS = 'Users are managed by the admin of this dashboard.';

  function view(a, req) {
    const me = req.signedIn.account;
    const self = a.id === me.id;
    const isSuper = isProvider(req);
    return {
      id: a.id,
      email: a.username,
      name: a.role === 'user' ? a.name : a.role === 'superadmin' ? 'Super admin' : a.name,
      role: a.role,
      access: a.role === 'user' ? a.access : 'admin',
      status: a.mustChange ? 'Pending' : 'Confirmed',
      active: a.role === 'admin' || a.role === 'superadmin' ? true : a.active,
      devices: accounts.devicesOf(a.id, listening()),
      self,
      // The super admin only helps the business's own account back in; its staff are the admin's to manage.
      canEdit: isSuper ? a.role === 'admin' || a.role === 'client' : a.role === 'user' && !self,
      canDelete: !isSuper && a.role === 'user' && !self,
      canSignOut: self || (isSuper ? a.role === 'admin' || a.role === 'client' : a.role === 'user'),
    };
  }

  /** The account a request names, if this person may act on it. */
  function target(req) {
    const user = accounts.getUser(req.params.id, req.ownerId);
    if (user) return user;
    const business = owner(req.ownerId);
    if (business?.id === req.params.id) return business;
    return null;
  }

  async function list(req) {
    const until = await accounts.supportUntil(req.ownerId);
    const provider = isProvider(req);
    // Without support access the super admin gets the number of users, not who they are. A client's dashboard is
    // always open to them, so there is nothing to switch there.
    const closed = provider && !until && !req.ownerId;
    const rows = [owner(req.ownerId), ...(closed ? [] : accounts.listUsers(req.ownerId))];
    const limit = await accounts.slotLimit(req.ownerId);
    return {
      users: rows.filter(Boolean).map((a) => view(a, req)),
      slots: { used: accounts.listUsers(req.ownerId).length, limit },
      canSetSlots: provider,
      canInvite: !provider,
      // Only there when there is a super admin to let in.
      support: accounts.superAccount() && !req.ownerId ? { until, hours: accounts.SUPPORT_HOURS } : null,
      passwordResetAt: await accounts.resetNotice(req.ownerId),
    };
  }

  router.get('/', route(async (req, res) => res.json(await list(req))));

  router.put('/support', route(async (req, res) => {
    if (isProvider(req)) return res.status(403).json({ error: 'Only the admin can allow support access.' });
    await accounts.setSupport(req.ownerId, req.body?.on === true);
    res.json((await list(req)).support);
  }));

  router.post('/reset-seen', route(async (req, res) => {
    if (!isProvider(req)) await accounts.clearResetNotice(req.ownerId);
    res.json({ ok: true });
  }));

  router.post('/users', route(async (req, res) => {
    if (isProvider(req)) return res.status(403).json({ error: NOT_YOURS });
    const user = await accounts.createUser(req.ownerId, req.body ?? {});
    res.status(201).json(view(user, req));
  }));

  router.patch('/users/:id', route(async (req, res) => {
    const account = target(req);
    if (!account) return res.status(404).json({ error: 'That user no longer exists.' });
    const row = view(account, req);
    if (!row.canEdit) return res.status(403).json({ error: 'You cannot change this account here.' });
    const body = req.body ?? {};
    if (account.role === 'user') return res.json(view(await accounts.updateUser(account.id, req.ownerId, body), req));
    // The business's own account: the super admin can only give it a new password.
    if (!body.password) return res.status(400).json({ error: 'Type a new password.' });
    if (account.role === 'client') await accounts.updateClient(account.id, { password: body.password });
    else await accounts.resetAdminPassword(body.password);
    res.json(view(accounts.getAccount(account.id), req));
  }));

  router.delete('/users/:id', route(async (req, res) => {
    const account = target(req);
    if (!account || !view(account, req).canDelete) return res.status(404).json({ error: 'That user cannot be removed.' });
    await accounts.removeUser(account.id, req.ownerId);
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
    await accounts.setSlotLimit(req.ownerId, req.body?.limit);
    res.json((await list(req)).slots);
  }));

  return router;
}
