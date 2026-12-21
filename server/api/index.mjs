// TATU API. Mounted by server/serve.mjs under /api when Supabase is configured.
//
// Accounts: players open an account with their full name, Ugandan phone number,
// date of birth (18+), district and a password, then log in with phone number and
// password only. Supabase Auth stores the account and the hashed password.
// Sessions live in HttpOnly cookies, so page scripts never see a token.
import { createSupabase, SupabaseError } from './supabase.mjs';
import { send, readJson, readRaw, parseCookies, cookie, rateLimiter, clientIp } from './http.mjs';
import * as v from './validate.mjs';
import { createNylonPay, NylonPayError, toUpdate } from '../payments/nylonpay.mjs';

const AT = 'tatu_at', RT = 'tatu_rt';
const REFRESH_MAX_AGE = 30 * 86400;

export function createApi(env) {
  const sb = createSupabase({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY, anonKey: env.SUPABASE_ANON_KEY });
  const secure = env.COOKIE_SECURE === 'true';
  const trustProxy = env.TRUST_PROXY === 'true';
  // How players sign in to Supabase Auth with their phone number:
  //   alias (default): each number maps to a private sign-in address <digits>@PHONE_LOGIN_DOMAIN.
  //                    Works on any Supabase project with no SMS provider.
  //   phone:           uses Supabase's phone provider directly (enable it under Authentication > Providers).
  const identityMode = (env.AUTH_IDENTITY || 'alias').toLowerCase();
  const aliasDomain = env.PHONE_LOGIN_DOMAIN || 'phone.tatu.invalid';
  const identity = phone => identityMode === 'phone' ? { phone } : { email: phone.slice(1) + '@' + aliasDomain };
  const minAge = +(env.MIN_AGE || 18);
  const withdrawalFeeBps = +(env.WITHDRAWAL_FEE_BPS || 1000);
  // Real-money payments: only with PAYMENTS_PROVIDER=nylonpay and its keys. The database
  // setting real_money_enabled must also be true, or every payment function refuses.
  const payments = (env.PAYMENTS_PROVIDER || '').toLowerCase() === 'nylonpay'
    ? (env.nylonPay || createNylonPay({ apiKey: env.NYLONPAY_API_KEY, apiSecret: env.NYLONPAY_API_SECRET, webhookSecret: env.NYLONPAY_WEBHOOK_SECRET, baseUrl: env.NYLONPAY_BASE_URL || undefined, sandbox: env.NYLONPAY_SANDBOX }))
    : null;

  const loginByIp = rateLimiter({ windowMs: 15 * 60e3, max: +(env.LOGIN_LIMIT_PER_IP || 30) });
  const loginByPhone = rateLimiter({ windowMs: 15 * 60e3, max: +(env.LOGIN_LIMIT_PER_PHONE || 8) });
  const registerByIp = rateLimiter({ windowMs: 60 * 60e3, max: +(env.REGISTER_LIMIT_PER_IP || 10) });
  const writesByUser = rateLimiter({ windowMs: 60e3, max: 60 });

  // Access tokens are checked with Supabase and cached briefly.
  const userCache = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, x] of userCache) if (x.until <= now) userCache.delete(k); }, 60e3).unref();

  function sessionCookies(s) {
    return [cookie(AT, s.access_token, { maxAge: s.expires_in || 3600, secure }), cookie(RT, s.refresh_token, { maxAge: REFRESH_MAX_AGE, secure })];
  }
  const clearCookies = () => [cookie(AT, '', { maxAge: 0, secure }), cookie(RT, '', { maxAge: 0, secure })];

  async function authenticate(req, res) {
    const c = parseCookies(req);
    if (c[AT]) {
      const hit = userCache.get(c[AT]);
      if (hit && hit.until > Date.now()) return hit.id;
      try {
        const u = await sb.auth.getUser(c[AT]);
        userCache.set(c[AT], { id: u.id, until: Date.now() + 60e3 });
        return u.id;
      } catch (e) { if (e.status !== 401 && e.status !== 403) throw e; }
    }
    if (c[RT]) {
      try {
        const s = await sb.auth.refresh(c[RT]);
        res.setHeader('Set-Cookie', sessionCookies(s));
        userCache.set(s.access_token, { id: s.user.id, until: Date.now() + 60e3 });
        return s.user.id;
      } catch (e) { if (e.status >= 500) throw e; }
    }
    res.setHeader('Set-Cookie', clearCookies());
    throw Object.assign(new Error('Please log in'), { status: 401, userFacing: true });
  }

  // ----------------------------------------------------------- routes
  const routes = [];
  const route = (method, pattern, opts, handler) => {
    if (typeof opts === 'function') { handler = opts; opts = {}; }
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, auth: opts.auth !== false, raw: opts.raw === true, handler });
  };
  const rpc = (fn, args) => sb.rpc(fn, args);

  route('GET', '/api/health', { auth: false }, async () => ({ ok: true }));
  route('GET', '/api/config', { auth: false }, async () => ({ backend: 'supabase', login: 'phone+password', minAge, realMoneyEnabled: !!payments, payments: payments ? 'nylonpay' : null }));

  route('POST', '/api/auth/register', { auth: false }, async ({ body, req, res }) => {
    const ip = clientIp(req, trustProxy);
    const lim = registerByIp(ip);
    if (!lim.ok) throw Object.assign(new Error('Too many sign-ups from this connection. Try again later.'), { status: 429, userFacing: true, retryAfter: lim.retryAfter });
    const phone = v.normalisePhone(body.phone);
    const profile = {
      full_name: v.fullName(body.full_name),
      phone,
      date_of_birth: v.dateOfBirth(body.date_of_birth, minAge),
      district: v.optionalText(body.district, 60, 'district'),
      email: v.optionalEmail(body.email)
    };
    const pw = v.password(body.password, phone);
    if (body.accept_terms !== true) throw new v.InputError('Please accept the rules and privacy notice', 'accept_terms');

    let user;
    try {
      user = await sb.auth.createUser({ ...identity(phone), password: pw, email_confirm: true, phone_confirm: true,
        user_metadata: { full_name: profile.full_name, phone }, app_metadata: { tatu: true } });
    } catch (e) {
      if (e.status === 422 || /already|exists|registered/i.test(e.message)) throw new v.InputError('An account with this phone number already exists. Log in instead.', 'phone');
      throw e;
    }
    try {
      await rpc('api_register', { user_id: user.id, ...profile });
    } catch (e) {
      await sb.auth.deleteUser(user.id).catch(() => {}); // keep Auth and profiles in step
      throw e;
    }
    const s = await sb.auth.signInWithPassword({ ...identity(phone), password: pw });
    res.setHeader('Set-Cookie', sessionCookies(s));
    return { user: await rpc('api_me', { user_id: user.id }) };
  });

  route('POST', '/api/auth/login', { auth: false }, async ({ body, req, res }) => {
    const ip = clientIp(req, trustProxy);
    let phone;
    try { phone = v.normalisePhone(body.phone); } catch { throw new v.InputError('Enter the phone number you signed up with', 'phone'); }
    const a = loginByIp(ip), b = loginByPhone(phone);
    if (!a.ok || !b.ok) throw Object.assign(new Error('Too many attempts. Wait a few minutes and try again.'), { status: 429, userFacing: true, retryAfter: Math.max(a.retryAfter, b.retryAfter) });
    if (typeof body.password !== 'string' || !body.password) throw new v.InputError('Enter your password', 'password');
    let s;
    try { s = await sb.auth.signInWithPassword({ ...identity(phone), password: body.password }); }
    catch (e) {
      if (e.status >= 400 && e.status < 500) throw Object.assign(new Error('Phone number or password is wrong'), { status: 401, userFacing: true });
      throw e;
    }
    const me = await rpc('api_me', { user_id: s.user.id });
    if (!me) throw Object.assign(new Error('This account is not set up for TATU'), { status: 403, userFacing: true });
    if (me.status !== 'active') throw Object.assign(new Error('This account is ' + me.status + '. Contact support.'), { status: 403, userFacing: true });
    res.setHeader('Set-Cookie', sessionCookies(s));
    return { user: me };
  });

  route('POST', '/api/auth/logout', { auth: false }, async ({ req, res }) => {
    const c = parseCookies(req);
    if (c[AT]) { userCache.delete(c[AT]); await sb.auth.signOut(c[AT]).catch(() => {}); }
    res.setHeader('Set-Cookie', clearCookies());
    return { ok: true };
  });

  // Like /me, but answers { user: null } instead of 401 when nobody is logged in.
  route('GET', '/api/auth/session', { auth: false }, async ({ req, res }) => {
    const c = parseCookies(req);
    if (!c[AT] && !c[RT]) return { user: null };
    try { return { user: await rpc('api_me', { user_id: await authenticate(req, res) }) }; }
    catch (e) { if (e.status === 401) return { user: null }; throw e; }
  });
  // Optional login: public data for visitors, more for a logged-in player.
  const maybeUser = async (req, res) => {
    const c = parseCookies(req);
    if (!c[AT] && !c[RT]) return null;
    try { return await authenticate(req, res); } catch (e) { if (e.status === 401) return null; throw e; }
  };
  // Everything the site shows, in one read: fixtures, visible pools, my tickets, groups, wallet, notifications.
  route('GET', '/api/state', { auth: false }, async ({ req, res }) => {
    const [state, settings] = await Promise.all([rpc('api_state', { user_id: await maybeUser(req, res) }), rpc('api_public_settings', {})]);
    return { ...state, settings };
  });
  route('GET', '/api/groups/preview', { auth: false }, async ({ req, res, query }) => {
    const code = String(query.get('code') || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) return { group: null };
    return rpc('api_group_preview', { code, user_id: await maybeUser(req, res) });
  });
  route('GET', '/api/auth/me', async ({ uid }) => ({ user: await rpc('api_me', { user_id: uid }) }));

  route('POST', '/api/auth/password', async ({ uid, body }) => {
    const me = await rpc('api_me', { user_id: uid });
    try { await sb.auth.signInWithPassword({ ...identity(me.phone), password: String(body.current_password || '') }); }
    catch { throw new v.InputError('Your current password is wrong', 'current_password'); }
    await sb.auth.updateUser(uid, { password: v.password(body.new_password, me.phone) });
    return { ok: true };
  });

  route('PATCH', '/api/me', async ({ uid, body }) => {
    const patch = { user_id: uid };
    if ('full_name' in body) patch.full_name = v.fullName(body.full_name);
    if ('district' in body) patch.district = v.optionalText(body.district, 60, 'district');
    if ('email' in body) patch.email = v.optionalEmail(body.email);
    if ('weekly_limit' in body) patch.weekly_limit = v.int(body.weekly_limit, 'weekly limit', { max: 10_000_000 });
    for (const k of ['notify_results', 'notify_closing']) if (k in body) patch[k] = body[k] === true;
    return { user: await rpc('api_update_profile', patch) };
  });
  route('POST', '/api/me/break', async ({ uid, body }) => ({ user: await rpc('api_take_break', { user_id: uid, days: v.int(body.days, 'days', { min: 1, max: 365 }) }) }));

  route('GET', '/api/wallet', async ({ uid }) => rpc('api_wallet', { user_id: uid }));
  route('POST', '/api/wallet/top-up', async ({ uid }) => rpc('api_demo_top_up', { user_id: uid }));
  // The platform fee is taken from the amount withdrawn, never from balances or prizes.
  route('POST', '/api/wallet/withdraw-preview', async ({ body }) => {
    const amount = v.int(body.amount, 'amount', { min: 1, max: 100_000_000 });
    const fee = Math.ceil(amount * withdrawalFeeBps / 10000);
    return { amount, fee, net: amount - fee, fee_bps: withdrawalFeeBps };
  });
  const noPayments = () => { throw Object.assign(new Error('Deposits and withdrawals are not available yet.'), { status: 403, userFacing: true }); };
  const providerError = e => Object.assign(new Error(e.message || 'The payment could not be started'), { status: 400, userFacing: true });
  // Records the request in the database first (a withdrawal leaves the balance at once), then asks Nylon Pay.
  // A clear refusal fails the request (a withdrawal goes back to the balance). If Nylon Pay can't be reached the
  // request stays open, because it may still have gone through; the status check settles it later.
  async function startPayment(kind, uid, body) {
    if (!payments) noPayments();
    const amount = v.int(body.amount, 'amount', { min: 1, max: 100_000_000 });
    const r = await rpc(kind === 'deposit' ? 'api_payment_start_deposit' : 'api_payment_start_withdrawal', { user_id: uid, amount });
    const req = { reference: r.id, phone: r.phone, name: r.full_name };
    try {
      const t = kind === 'deposit'
        ? await payments.collect({ ...req, amount: r.amount, description: 'TATU wallet deposit' })
        : await payments.payout({ ...req, amount: r.payout, description: 'TATU wallet withdrawal' });
      const u = toUpdate(r.id, t, 'start');
      return u.status ? rpc('api_payment_update', u) : rpc('api_payment_get', { user_id: uid, reference: r.id });
    } catch (e) {
      if (!(e instanceof NylonPayError)) throw e;
      if (e.refused) { await rpc('api_payment_update', { reference: r.id, status: 'failed', failure_reason: e.message, source: 'start' }); throw providerError(e); }
      console.error(new Date().toISOString(), 'nylonpay', kind, r.id, e.type, e.message);
      return rpc('api_payment_get', { user_id: uid, reference: r.id });
    }
  }
  async function refreshPayment(reference) {
    const t = await payments.status(reference);
    const u = toUpdate(reference, t, 'status');
    return u.status ? rpc('api_payment_update', u) : null;
  }
  route('POST', '/api/wallet/deposit', async ({ uid, body }) => startPayment('deposit', uid, body));
  route('POST', '/api/wallet/withdraw', async ({ uid, body }) => startPayment('withdrawal', uid, body));
  route('GET', '/api/payments/:id', async ({ uid, params }) => {
    const ref = v.uuid(params.id);
    let r = await rpc('api_payment_get', { user_id: uid, reference: ref });
    if (payments && ['pending', 'processing', 'on_hold'].includes(r.status)) {
      try { if (await refreshPayment(ref)) r = await rpc('api_payment_get', { user_id: uid, reference: ref }); }
      catch (e) { if (!(e instanceof NylonPayError)) throw e; }
    }
    return r;
  });
  // Nylon Pay calls this when a payment changes. Set it in the Nylon Pay dashboard as
  // https://<site>/api/payments/nylonpay/webhook. Only correctly signed, fresh calls are used.
  route('POST', '/api/payments/nylonpay/webhook', { auth: false, raw: true }, async ({ body }) => {
    if (!payments) throw Object.assign(new Error('Not found'), { status: 404, userFacing: true });
    const msg = payments.verifyWebhook(body.raw, body.headers);
    if (!msg) throw Object.assign(new Error('Invalid signature'), { status: 401, userFacing: true });
    const t = msg.payload || {};
    if (!/^[0-9a-f-]{36}$/i.test(String(t.reference || ''))) return { ok: true, ignored: true };
    const u = toUpdate(String(t.reference).toLowerCase(), t, 'webhook');
    if (!u.status) return { ok: true, ignored: true };
    try { await rpc('api_payment_update', u); }
    catch (e) { if (e.userFacing && /not found/i.test(e.message)) return { ok: true, ignored: true }; throw e; }
    return { ok: true };
  });

  route('GET', '/api/game-weeks', async () => rpc('api_game_weeks', {}));
  route('GET', '/api/pools', async ({ uid, query }) => rpc('api_pools', { user_id: uid, game_week_id: query.get('week') || null }));
  route('GET', '/api/pools/:id', async ({ uid, params }) => rpc('api_pool', { user_id: uid, pool_id: v.uuid(params.id) }));
  route('POST', '/api/pools/:id/enter', async ({ uid, params, body }) => rpc('api_enter_pool', { user_id: uid, pool_id: v.uuid(params.id), picks: v.picks(body.picks) }));
  route('GET', '/api/tickets', async ({ uid }) => rpc('api_my_tickets', { user_id: uid }));
  route('PUT', '/api/tickets/:id', async ({ uid, params, body }) => rpc('api_update_ticket', { user_id: uid, ticket_id: v.uuid(params.id), picks: v.picks(body.picks) }));

  route('GET', '/api/notifications', async ({ uid }) => rpc('api_notifications', { user_id: uid }));
  route('POST', '/api/notifications/read', async ({ uid }) => rpc('api_notifications', { user_id: uid, mark_read: true }));

  route('GET', '/api/groups', async ({ uid }) => rpc('api_my_groups', { user_id: uid }));
  route('POST', '/api/groups', async ({ uid, body }) => {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 3 || name.length > 40) throw new v.InputError('Group names are 3 to 40 characters', 'name');
    return rpc('api_create_group', { user_id: uid, name, description: v.optionalText(body.description, 160, 'description') || '', approval_required: body.approval_required === true });
  });
  route('POST', '/api/groups/join', async ({ uid, body }) => {
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{6}$/.test(code)) throw new v.InputError('Invite codes are 6 letters and numbers', 'code');
    return rpc('api_join_group', { user_id: uid, code });
  });
  route('GET', '/api/groups/:id', async ({ uid, params }) => rpc('api_group', { user_id: uid, group_id: v.uuid(params.id) }));
  route('POST', '/api/groups/:id/members', async ({ uid, params, body }) => rpc('api_set_member', { user_id: uid, group_id: v.uuid(params.id), member_id: v.uuid(body.member_id), status: body.status === 'member' ? 'member' : 'removed' }));
  route('POST', '/api/groups/:id/settings', async ({ uid, params, body }) => {
    const args = { user_id: uid, group_id: v.uuid(params.id) };
    if (body.name !== undefined) args.name = v.optionalText(body.name, 40, 'group name') || '';
    if (body.description !== undefined) args.description = v.optionalText(body.description, 160, 'description') || '';
    if (body.approval_required !== undefined) args.approval_required = !!body.approval_required;
    return rpc('api_update_group', args);
  });
  route('POST', '/api/groups/:id/invite', async ({ uid, params }) => rpc('api_regenerate_invite', { user_id: uid, group_id: v.uuid(params.id) }));
  route('POST', '/api/groups/:id/pools', async ({ uid, params, body }) => rpc('api_create_private_pool', {
    user_id: uid, group_id: v.uuid(params.id), game_week_id: /^w\d{8}$/.test(body.game_week_id || '') ? body.game_week_id : '',
    entry_fee: v.int(body.entry_fee, 'entry fee', { min: 1 }), name: v.optionalText(body.name, 60, 'name'),
    fixture_ids: Array.isArray(body.fixture_ids) ? body.fixture_ids.map(x => v.int(x, 'match')) : undefined }));
  route('POST', '/api/reports', async ({ uid, body }) => {
    if (!['group', 'user', 'pool'].includes(body.target_type)) throw new v.InputError('Choose what you are reporting', 'target_type');
    const reason = v.optionalText(body.reason, 500, 'reason');
    if (!reason || reason.length < 3) throw new v.InputError('Tell us what is wrong', 'reason');
    return rpc('api_report', { user_id: uid, target_type: body.target_type, target_id: String(body.target_id || '').slice(0, 64), reason });
  });

  // Admin. Every function re-checks the admin role inside the database.
  route('GET', '/api/admin/overview', async ({ uid }) => rpc('api_admin_overview', { admin_id: uid }));
  route('GET', '/api/admin/users', async ({ uid, query }) => rpc('api_admin_users', { admin_id: uid, q: (query.get('q') || '').slice(0, 40) || null }));
  route('POST', '/api/admin/users/:id/status', async ({ uid, params, body }) => {
    if (!['active', 'suspended', 'closed'].includes(body.status)) throw new v.InputError('Invalid status', 'status');
    return rpc('api_admin_set_user_status', { admin_id: uid, target_id: v.uuid(params.id), status: body.status });
  });
  route('POST', '/api/admin/fixtures/:id/confirm', async ({ uid, params, body }) => {
    const args = { admin_id: uid, fixture_id: v.int(params.id, 'match') };
    if (body.home_goals !== undefined) { args.home_goals = v.int(body.home_goals, 'home goals', { max: 30 }); args.away_goals = v.int(body.away_goals, 'away goals', { max: 30 }); }
    return rpc('api_admin_confirm_result', args);
  });
  route('POST', '/api/admin/fixtures/:id/status', async ({ uid, params, body }) => {
    if (!['scheduled', 'postponed', 'abandoned', 'cancelled', 'final'].includes(body.status)) throw new v.InputError('Invalid status', 'status');
    return rpc('api_admin_set_fixture_status', { admin_id: uid, fixture_id: v.int(params.id, 'match'), status: body.status, note: v.optionalText(body.note, 120, 'note') || '' });
  });
  route('POST', '/api/admin/pools/:id/settle', async ({ uid, params }) => rpc('api_admin_settle_pool', { admin_id: uid, pool_id: v.uuid(params.id) }));
  route('POST', '/api/admin/pools/:id/reverse', async ({ uid, params, body }) => rpc('api_admin_reverse_settlement', { admin_id: uid, pool_id: v.uuid(params.id), reason: v.optionalText(body.reason, 300, 'reason'), fixture_id: body.fixture_id === undefined ? undefined : v.int(body.fixture_id, 'match') }));
  route('POST', '/api/admin/pools/:id/suspend', async ({ uid, params, body }) => rpc('api_admin_suspend_pool', { admin_id: uid, pool_id: v.uuid(params.id), suspended: body.suspended !== false }));
  const isoTime = (x, field) => { const t = new Date(typeof x === 'number' ? x : String(x || '')); if (isNaN(t)) throw new v.InputError('Enter a valid ' + field, field); return t.toISOString(); };
  const idList = (x, field) => { if (!Array.isArray(x) || x.length > 200) throw new v.InputError('Invalid ' + field, field); return x.map(i => v.int(i, field)); };
  route('POST', '/api/admin/pools', async ({ uid, body }) => rpc('api_admin_create_public_pools', {
    admin_id: uid, game_week_id: String(body.game_week_id || ''), fixture_ids: idList(body.fixture_ids, 'matches'),
    levels: idList(body.levels, 'entry levels'), label: v.optionalText(body.label, 60, 'label') || '' }));
  route('POST', '/api/admin/pools/:id/refund', async ({ uid, params, body }) => rpc('api_admin_refund_pool', { admin_id: uid, pool_id: v.uuid(params.id), reason: v.optionalText(body.reason, 200, 'reason') || '' }));
  route('POST', '/api/admin/weeks', async ({ uid, body }) => rpc('api_admin_save_game_week', {
    admin_id: uid, id: body.id ? String(body.id) : undefined, name: v.optionalText(body.name, 40, 'name') || '',
    starts_at: isoTime(body.starts_at, 'start'), ends_at: isoTime(body.ends_at, 'end') }));
  route('POST', '/api/admin/fixtures', async ({ uid, body }) => rpc('api_admin_save_fixture', {
    admin_id: uid, id: body.id === undefined || body.id === null ? undefined : v.int(body.id, 'match'), game_week_id: String(body.game_week_id || ''),
    home: v.optionalText(body.home, 40, 'home team') || '', away: v.optionalText(body.away, 40, 'away team') || '',
    venue: v.optionalText(body.venue, 60, 'venue') || '', kickoff_at: isoTime(body.kickoff_at, 'kick-off') }));
  route('POST', '/api/admin/settings', async ({ uid, body }) => {
    const values = {};
    for (const [k, x] of Object.entries(body.values || {})) values[String(k).slice(0, 40)] = v.int(x, k, { min: 0, max: 10_000_000 });
    return rpc('api_admin_update_settings', { admin_id: uid, values });
  });
  route('GET', '/api/admin/groups', async ({ uid }) => rpc('api_admin_groups', { admin_id: uid }));
  route('POST', '/api/admin/groups/:id/suspend', async ({ uid, params, body }) => rpc('api_admin_set_group_suspended', { admin_id: uid, group_id: v.uuid(params.id), suspended: body.suspended !== false }));
  route('POST', '/api/admin/reports/:id', async ({ uid, params, body }) => rpc('api_admin_resolve_report', { admin_id: uid, report_id: v.int(params.id, 'report'), action: body.action === 'suspend' ? 'suspend' : 'dismiss' }));
  route('GET', '/api/admin/audit', async ({ uid }) => rpc('api_admin_audit', { admin_id: uid }));

  // ----------------------------------------------------------- dispatcher
  async function handle(req, res) {
    const url = new URL(req.url, 'http://local');
    const match = routes.find(r => r.re.test(url.pathname) && r.method === req.method);
    if (!match) {
      const exists = routes.some(r => r.re.test(url.pathname));
      return send(res, exists ? 405 : 404, { error: exists ? 'Method not allowed' : 'Not found' });
    }
    try {
      // Cross-site requests cannot add custom headers without CORS, which this API never grants.
      if (req.method !== 'GET' && !match.raw && req.headers['x-tatu'] !== '1') throw Object.assign(new Error('Missing X-TATU header'), { status: 403, userFacing: true });
      const params = Object.fromEntries(match.keys.map((k, i) => [k, decodeURIComponent(match.re.exec(url.pathname)[i + 1])]));
      const body = match.raw ? { raw: await readRaw(req), headers: req.headers } : await readJson(req);
      const uid = match.auth ? await authenticate(req, res) : null;
      if (uid && req.method !== 'GET') {
        const lim = writesByUser(uid);
        if (!lim.ok) throw Object.assign(new Error('Slow down a little and try again'), { status: 429, userFacing: true, retryAfter: lim.retryAfter });
      }
      const data = await match.handler({ req, res, body, params, query: url.searchParams, uid });
      send(res, 200, data);
    } catch (e) {
      const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
      if (!e.userFacing) console.error(new Date().toISOString(), req.method, url.pathname, e instanceof SupabaseError ? `Supabase ${e.status} ${e.code}: ${e.message}` : e.stack || e.message);
      const headers = e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {};
      if (e.closeConnection) headers.Connection = 'close';
      send(res, e.userFacing ? status : (status === 503 ? 503 : 500), { error: e.userFacing ? e.message : 'Something went wrong. Please try again.', field: e.field }, headers);
    }
  }

  async function syncFeed(feed) {
    const r = await rpc('api_sync_fixtures', { provider: feed.provider, game_weeks: feed.gameWeeks, fixtures: feed.fixtures });
    // Confirm feed results that have stood long enough, then settle finished pools (an admin setting).
    try { r.auto = await rpc('api_auto_results', {}); } catch (e) { r.auto = { error: e.message }; }
    return r;
  }

  // Builds data/fixtures.json (the format the pages read) from the database.
  async function feedFromDb(minFixtures = 20) {
    const since = new Date(Date.now() - 21 * 86400e3).toISOString();
    const [weeks, rows] = await Promise.all([
      sb.select('game_weeks?select=id,name,starts_at,ends_at&ends_at=gt.' + since + '&order=starts_at'),
      sb.select('fixtures?select=provider,provider_ref,game_week_id,competition,matchday,home_team,away_team,venue,kickoff_at,status,status_note,live_home,live_away,live_minute,home_goals,away_goals&kickoff_at=gt.' + since + '&provider_ref=not.is.null&order=kickoff_at&limit=2000')
    ]);
    const count = {};
    for (const f of rows) count[f.game_week_id] = (count[f.game_week_id] || 0) + 1;
    const provider = (rows.find(f => f.provider !== 'manual') || {}).provider || null;
    return {
      provider, generatedAt: Date.now(),
      note: provider ? 'Fixtures and scores from ' + provider + '. Results stay unconfirmed until a TATU admin confirms them.' : '',
      gameWeeks: weeks.map(w => ({ id: w.id, name: w.name, startsAt: Date.parse(w.starts_at), endsAt: Date.parse(w.ends_at), fixtureCount: count[w.id] || 0, meetsMinimum: (count[w.id] || 0) >= minFixtures })),
      fixtures: rows.map(f => ({
        providerRef: f.provider_ref, gwId: f.game_week_id, league: f.competition, matchday: f.matchday ?? null, home: f.home_team, away: f.away_team, venue: f.venue,
        kickoff: Date.parse(f.kickoff_at), status: f.status, statusNote: f.status_note,
        live: f.status === 'live' && f.live_home != null ? { home: f.live_home, away: f.live_away, minute: f.live_minute } : null,
        result90: f.status === 'final' && f.home_goals != null ? { home: f.home_goals, away: f.away_goals } : null
      }))
    };
  }

  // Asks Nylon Pay about requests that are still open (missed webhooks, timeouts). Run on a schedule.
  async function reconcilePayments() {
    if (!payments) return { checked: 0 };
    const refs = await rpc('api_payments_open', {});
    let changed = 0, errors = 0;
    for (const { id, created_at } of refs) {
      try { const r = await refreshPayment(id); if (r && !r.unchanged) changed++; }
      catch (e) {
        // Nylon Pay never received it (the start call failed on the way): close it, which returns a withdrawal.
        if (e instanceof NylonPayError && e.type === 'not_found' && Date.now() - Date.parse(created_at) > 15 * 60e3) {
          await rpc('api_payment_update', { reference: id, status: 'failed', failure_reason: 'Nylon Pay has no record of this payment', source: 'reconcile' }); changed++;
        } else { errors++; console.error('reconcile', id, e.message); }
      }
    }
    return { checked: refs.length, changed, errors };
  }

  return { handle, syncFeed, feedFromDb, reconcilePayments };
}
