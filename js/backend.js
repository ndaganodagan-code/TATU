/* Connects the site to the TATU API (server/api) when it is running with Supabase.
   Without it, the site stays a fully in-browser demo. Sessions are HttpOnly
   cookies set by the server, so no token is ever readable from page scripts.

   Live mode: the server is the only source of truth. The page loads everything it
   may show from GET /api/state into its local copy (WP.db), and every action
   (joining a group, entering a pool, topping up...) is sent to the server, after
   which the copy is reloaded. Pages keep reading WP.q as before. */
(function () {
  const WP = window.WP;
  const call = async (method, path, body) => {
    const r = await fetch(path, {
      method, credentials: 'same-origin',
      headers: body !== undefined || method !== 'GET' ? { 'Content-Type': 'application/json', 'X-TATU': '1' } : {},
      body: body !== undefined ? JSON.stringify(body) : method !== 'GET' ? '{}' : undefined
    });
    let data = null; try { data = await r.json(); } catch (e) {}
    if (!r.ok) throw Object.assign(new Error((data && data.error) || 'Something went wrong. Please try again.'), { userFacing: true, status: r.status, field: data && data.field });
    return data;
  };

  let syncing = null;
  // Reload the page's copy of the server data. Redraws only when something changed,
  // so a form someone is filling in is not wiped by a background refresh.
  async function sync(redraw = true) {
    if (!syncing) syncing = call('GET', '/api/state').finally(() => { syncing = null; });
    const s = await syncing;
    const { server_time, ...rest } = s, json = JSON.stringify(rest);
    let h = json.length; for (let i = 0; i < json.length; i++) h = (h * 31 + json.charCodeAt(i)) | 0;
    const sig = json.length + ':' + h;
    const changed = !WP.db || !WP.db.live || !WP.db.loadedAt || WP.db.stateSig !== sig;
    if (!changed) return s;
    const firstLoad = !(WP.db && WP.db.live && WP.db.loadedAt);
    const typing = () => { const a = document.activeElement; return a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'checkbox' && a.type !== 'radio'; };
    // Don't wipe a form someone is filling in; the next refresh picks the change up.
    if (redraw && !firstLoad && typing()) return s;
    WP.api.applyState(s); WP.db.stateSig = sig; WP.save();
    if (redraw && WP.refresh) WP.refresh();
    return s;
  }
  const fail = msg => { throw Object.assign(new Error(msg), { userFacing: true }); };
  const serverPicks = picks => { const o = {}; Object.entries(picks || {}).forEach(([k, v]) => { if (/^f\d+$/.test(k)) o[k.slice(1)] = v; }); return o; };

  const backend = WP.backend = {
    enabled: false,
    call,
    sync,
    ready: (location.protocol.startsWith('http') ? fetch('/api/config', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null) : Promise.resolve(null))
      .then(cfg => { backend.enabled = !!(cfg && cfg.backend); backend.config = cfg; return backend.enabled; })
      .catch(() => false),
    async register(form) { const r = await call('POST', '/api/auth/register', form); await sync(false); return r.user; },
    async login(phone, password) { const r = await call('POST', '/api/auth/login', { phone, password }); await sync(false); return r.user; },
    async logout() { try { await call('POST', '/api/auth/logout'); } catch (e) {} WP.api.signOut(); try { await sync(false); } catch (e) {} }
  };

  // Live-mode versions of every player action. Each returns a promise.
  function installLiveApi() {
    const api = WP.api, q = WP.q;
    if (api._live) return;
    api._live = true;
    const after = async p => { const r = await p; await sync(false); return r; };
    const ownGroup = id => { const g = q.group(id); if (!g) fail('Group not found.'); return g; };
    Object.assign(api, {
      async enterPool(poolId, picks) {
        const r = await call('POST', '/api/pools/' + encodeURIComponent(poolId) + '/enter', { picks: serverPicks(picks) });
        await sync(false); return q.ticket(r.ticket_id) || { id: r.ticket_id, revisions: [] };
      },
      async updateTicket(ticketId, picks) {
        const r = await call('PUT', '/api/tickets/' + encodeURIComponent(ticketId), { picks: serverPicks(picks) });
        await sync(false); const t = q.ticket(r.ticket_id) || { id: r.ticket_id }; return { ...t, revisions: [{}] };
      },
      async demoTopUp() { const me = WP.db.session.userId, before = api.balance(me); await after(call('POST', '/api/wallet/top-up')); return api.balance(me) - before; },
      // Real money (Nylon Pay). The server refuses unless real money is switched on.
      async deposit(amount) { return after(call('POST', '/api/wallet/deposit', { amount: Number(amount) })); },
      async withdraw(amount) { return after(call('POST', '/api/wallet/withdraw', { amount: Number(amount) })); },
      async paymentStatus(id) { return call('GET', '/api/payments/' + encodeURIComponent(id)); },
      resetBalance() { fail('Use "Add demo credit" instead. Balance resets are not available on the live site.'); },
      async createGroup({ name, description, approvalRequired }) {
        const r = await call('POST', '/api/groups', { name, description, approval_required: !!approvalRequired });
        await sync(false); return q.group(r.id) || { id: r.id };
      },
      async updateGroup(groupId, patch) {
        const body = {};
        if ('name' in patch) body.name = patch.name;
        if ('description' in patch) body.description = patch.description;
        if ('approvalRequired' in patch) body.approval_required = !!patch.approvalRequired;
        return after(call('POST', '/api/groups/' + groupId + '/settings', body));
      },
      async regenerateInvite(groupId) { ownGroup(groupId); const r = await call('POST', '/api/groups/' + groupId + '/invite'); await sync(false); return r.invite_code; },
      async joinGroup(code) {
        const r = await call('POST', '/api/groups/join', { code: String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '') });
        await sync(false); return { id: r.group_id, status: r.status };
      },
      findGroupByCode(c) { c = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return WP.db.groups.find(g => g.inviteCode === c && !g.suspended) || null; },
      async setMember(groupId, userId, action) {
        ownGroup(groupId);
        if (!/^[0-9a-f-]{36}$/i.test(userId)) fail('Member not found.');
        return after(call('POST', '/api/groups/' + groupId + '/members', { member_id: userId, status: action === 'approve' ? 'member' : 'removed' }));
      },
      async reportGroup(groupId, reason) { return call('POST', '/api/reports', { target_type: 'group', target_id: groupId, reason }); },
      async createPrivatePool(groupId, { name, gwId, fixtureIds, entryFee }) {
        const ids = fixtureIds.map(id => (q.fixture(id) || {}).serverId).filter(Boolean);
        const r = await call('POST', '/api/groups/' + groupId + '/pools', { name, game_week_id: gwId, entry_fee: Number(entryFee), fixture_ids: ids });
        await sync(false); return q.pool(r.id) || { id: r.id };
      },
      async markRead() { WP.db.notifications.forEach(n => { n.read = true; }); WP.save(); try { await call('POST', '/api/notifications/read'); } catch (e) {} },
      async updateProfile(patch) {
        const body = {};
        if ('name' in patch) body.full_name = patch.name;
        if ('prefs' in patch) { const p = patch.prefs; body.notify_results = !!p.notifyResults; body.notify_closing = !!p.notifyClosing; body.weekly_limit = parseInt(p.weeklyLimit, 10) || 0; }
        if (!Object.keys(body).length) return q.me();
        await after(call('PATCH', '/api/me', body)); return q.me();
      },
      async takeBreak(days) { return after(call('POST', '/api/me/break', { days })); }
    });
    // Admin actions the server supports; any other admin tool says so instead of changing only this page.
    const adm = api.admin || (api.admin = {});
    const fx = id => { const f = q.fixture(id); if (!f || !f.serverId) fail('Match not found.'); return f.serverId; };
    const notYet = () => fail('This admin action is not available on the live site yet.');
    Object.keys(adm).forEach(k => { if (typeof adm[k] === 'function') adm[k] = notYet; });
    Object.assign(adm, {
      async confirmResult(id) { return after(call('POST', '/api/admin/fixtures/' + fx(id) + '/confirm', {})); },
      async correctResult(id, { home, away }) { return after(call('POST', '/api/admin/fixtures/' + fx(id) + '/confirm', { home_goals: Number(home), away_goals: Number(away) })); },
      async enterResult(id, { home, away }) { return after(call('POST', '/api/admin/fixtures/' + fx(id) + '/confirm', { home_goals: Number(home), away_goals: Number(away) })); },
      async setFixtureStatus(id, status, note) { return after(call('POST', '/api/admin/fixtures/' + fx(id) + '/status', { status, note })); },
      async settle(id) { return after(call('POST', '/api/admin/pools/' + id + '/settle')); },
      async suspendPool(id, on) { return after(call('POST', '/api/admin/pools/' + id + '/suspend', { suspended: !!on })); },
      async createPublicPools({ gwId, fixtureIds, levels, subsetLabel }) { return after(call('POST', '/api/admin/pools', { game_week_id: gwId, fixture_ids: fixtureIds.map(fx), levels: levels.map(Number), label: subsetLabel || '' })); },
      async fetchUsers(term) { return call('GET', '/api/admin/users' + (term ? '?q=' + encodeURIComponent(term) : '')); },
      async fetchGroups() { return call('GET', '/api/admin/groups'); },
      async setGroupSuspended(id, on) { return after(call('POST', '/api/admin/groups/' + id + '/suspend', { suspended: !!on })); },
      async resolveReport(id, action) { return after(call('POST', '/api/admin/reports/' + id, { action })); },
      async refundPool(id, reason) { return after(call('POST', '/api/admin/pools/' + id + '/refund', { reason })); },
      async createGameWeek({ name, startsAt, endsAt }) { return after(call('POST', '/api/admin/weeks', { name, starts_at: startsAt, ends_at: endsAt })); },
      async updateGameWeek(id, { name, startsAt, endsAt }) { return after(call('POST', '/api/admin/weeks', { id, name, starts_at: startsAt, ends_at: endsAt })); },
      async saveFixture({ id, gwId, home, away, venue, kickoff }) { return after(call('POST', '/api/admin/fixtures', { id: id ? fx(id) : undefined, game_week_id: gwId, home, away, venue, kickoff_at: kickoff })); },
      async updateSettings(values) { return after(call('POST', '/api/admin/settings', { values })); },
      async setUserStatus(userId, status) { if (!/^[0-9a-f-]{36}$/i.test(userId)) fail('Player not found.'); return after(call('POST', '/api/admin/users/' + userId + '/status', { status })); }
    });
  }
  backend.installLiveApi = installLiveApi;

  // If this browser was live last time, switch the actions over straight away.
  try { if (localStorage.getItem('tatu-mode') === 'live') installLiveApi(); } catch (e) {}

  const pageReady = new Promise(r => document.readyState === 'complete' ? r() : window.addEventListener('load', r));
  Promise.all([backend.ready, pageReady]).then(async ([on]) => {
    if (!WP.db) return;
    if (!on) { if (WP.api.isLive()) { WP.api.setLive(false); location.reload(); } return; }
    if (!WP.api.isLive()) { WP.api.setLive(true); WP.refresh && WP.refresh(); }
    installLiveApi();
    try { await sync(true); } catch (e) { WP.db.loadError = true; WP.refresh && WP.refresh(); }
    // Keep scores, entries and lock states fresh.
    setInterval(() => { if (!document.hidden) sync(true).catch(() => {}); }, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - (WP.db.loadedAt || 0) > 30000) sync(true).catch(() => {}); });
  });
})();
