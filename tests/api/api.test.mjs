// API tests: node --test tests/api/   (needs a local PostgreSQL; see tests/db/run.sh)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { startMockSupabase } from './mock-supabase.mjs';
import { createApi } from '../../server/api/index.mjs';
import * as v from '../../server/api/validate.mjs';

let sb, server, base;
before(async () => {
  execFileSync('sh', ['tests/db/run.sh'], { stdio: 'ignore' }); // fresh database with migrations
  execFileSync('psql', ['-q', '-d', 'tatu_test', '-c', 'TRUNCATE public.profiles, auth.users CASCADE']);
  sb = await startMockSupabase();
  const api = createApi({ SUPABASE_URL: sb.url, SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', SUPABASE_ANON_KEY: 'sb_publishable_test' });
  server = createServer((req, res) => api.handle(req, res));
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => { server.close(); sb.close(); });

function client() {
  let jar = {};
  return async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-TATU': '1', Cookie: Object.entries(jar).map(([k, x]) => k + '=' + x).join('; '), ...headers }, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const [k, x] = kv.split('='); if (x) jar[k] = x; else delete jar[k]; }
    return { status: r.status, body: await r.json(), jar };
  };
}

const signup = { full_name: 'Grace Namuli', phone: '0772 123 456', date_of_birth: '1998-03-14', district: 'Wakiso', password: 'ballers2026', accept_terms: true };

test('phone numbers normalise to +256', () => {
  for (const p of ['0772123456', '772 123 456', '+256 772 123 456', '256-772-123-456']) assert.equal(v.normalisePhone(p), '+256772123456');
  assert.throws(() => v.normalisePhone('0412 123 456'));
  assert.throws(() => v.normalisePhone('12345'));
});

test('date of birth must be 18+', () => {
  const today = new Date('2026-12-04T10:00:00Z');
  assert.equal(v.dateOfBirth('2008-12-04', 18, today), '2008-12-04');
  assert.throws(() => v.dateOfBirth('2008-12-05', 18, today), /18 or older/);
  assert.throws(() => v.dateOfBirth('2001-02-30', 18, today), /valid/);
});

test('register, then log in with phone and password only', async () => {
  const a = client();
  const r = await a('POST', '/api/auth/register', signup);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.phone, '+256772123456');
  assert.equal(r.body.user.full_name, 'Grace Namuli');
  assert.equal(r.body.user.balance, 100000);
  assert.ok(r.jar.tatu_at && r.jar.tatu_rt, 'session cookies set');

  const me = await a('GET', '/api/auth/me');
  assert.equal(me.body.user.district, 'Wakiso');

  const b = client();
  assert.equal((await b('POST', '/api/auth/login', { phone: '+256772123456', password: 'wrong-pass1' })).status, 401);
  const ok = await b('POST', '/api/auth/login', { phone: '0772123456', password: 'ballers2026' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.handle, 'gracenamuli');
});

test('duplicate phone, under-18, weak password and missing terms are refused', async () => {
  const a = client();
  let r = await a('POST', '/api/auth/register', { ...signup, phone: '+256 772 123 456' });
  assert.equal(r.status, 400); assert.match(r.body.error, /already exists/);
  r = await a('POST', '/api/auth/register', { ...signup, phone: '0700000001', date_of_birth: '2012-01-01' });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'date_of_birth');
  r = await a('POST', '/api/auth/register', { ...signup, phone: '0700000001', password: '12345678' });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'password');
  r = await a('POST', '/api/auth/register', { ...signup, phone: '0700000001', accept_terms: false });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'accept_terms');
});

test('protected routes need a session; writes need the X-TATU header', async () => {
  const a = client();
  assert.equal((await a('GET', '/api/wallet')).status, 401);
  await a('POST', '/api/auth/login', { phone: '0772123456', password: 'ballers2026' });
  assert.equal((await a('GET', '/api/wallet')).body.balance, 100000);
  assert.equal((await a('POST', '/api/wallet/top-up', {}, { 'X-TATU': '' })).status, 403);
  const top = await a('POST', '/api/wallet/top-up', {});
  assert.equal(top.body.balance, 150000);
  const pv = await a('POST', '/api/wallet/withdraw-preview', { amount: 10001 });
  assert.deepEqual([pv.body.fee, pv.body.net], [1001, 9000]);
  assert.equal((await a('POST', '/api/wallet/withdraw', { amount: 1000 })).status, 403);
});

test('session refreshes from the refresh cookie when the access token is gone', async () => {
  const a = client();
  const r = await a('POST', '/api/auth/login', { phone: '0772123456', password: 'ballers2026' });
  delete r.jar.tatu_at;
  const me = await a('GET', '/api/auth/me');
  assert.equal(me.status, 200);
  assert.ok(me.jar.tatu_at, 'new access cookie');
});

test('enter a pool from a synced feed, one ticket only, then log out', async () => {
  const now = Date.now();
  await sb.psql(`SET ROLE service_role; SELECT public.api_sync_fixtures(:'f'::jsonb)`, { f: JSON.stringify({
    provider: 'test', game_weeks: [{ id: 'w20991201', name: 'Week of test', startsAt: now - 86400e3, endsAt: now + 6 * 86400e3 }],
    fixtures: Array.from({ length: 20 }, (_, i) => ({ providerRef: 'api:' + i, gwId: 'w20991201', league: 'Premier League', home: 'H' + i, away: 'A' + i, kickoff: now + 2 * 86400e3 + i * 6e5, status: 'scheduled' })) }) });
  const a = client();
  await a('POST', '/api/auth/login', { phone: '0772123456', password: 'ballers2026' });
  const pools = (await a('GET', '/api/pools?week=w20991201')).body;
  assert.equal(pools.length, 4); // UGX 20,000 and 50,000 pools are made by the admin
  const pool = (await a('GET', '/api/pools/' + pools[0].id)).body;
  assert.equal(pool.matches.length, 20);
  const picks = Object.fromEntries(pool.matches.map(m => [m.id, 'D']));
  const e = await a('POST', `/api/pools/${pool.id}/enter`, { picks });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.balance, 150000 - pool.entry_fee);
  const again = await a('POST', `/api/pools/${pool.id}/enter`, { picks });
  assert.equal(again.status, 400); assert.match(again.body.error, /already have a ticket/);
  picks[pool.matches[0].id] = 'H';
  assert.equal((await a('PUT', '/api/tickets/' + e.body.ticket_id, { picks })).status, 200);
  assert.equal((await a('GET', '/api/tickets')).body.length, 1);
  assert.equal((await a('GET', '/api/admin/overview')).status, 400, 'not an admin');
  await a('POST', '/api/auth/logout', {});
  assert.equal((await a('GET', '/api/tickets')).status, 401);
});

test('bad input never leaks internals', async () => {
  const a = client();
  await a('POST', '/api/auth/login', { phone: '0772123456', password: 'ballers2026' });
  const r = await a('GET', '/api/pools/not-a-uuid');
  assert.equal(r.status, 400); assert.equal(r.body.error, 'Not found');
  const big = await a('POST', '/api/groups', { name: 'x'.repeat(40000) });
  assert.equal(big.status, 413);
});

// ------------------------------------------------------------- Nylon Pay payments
import { createHmac } from 'node:crypto';
import { NylonPayError, verifyWebhook } from '../../server/payments/nylonpay.mjs';

const WEBHOOK_SECRET = 'whsec_test';
function nylonFake() {
  const calls = [];
  const fake = {
    calls, next: null,
    collect: async x => { calls.push(['collect', x]); return fake.respond(x); },
    payout: async x => { calls.push(['payout', x]); return fake.respond(x); },
    status: async ref => { calls.push(['status', ref]); return fake.respond({ reference: ref }); },
    respond(x) { const n = fake.next; if (n instanceof Error) throw n; return typeof n === 'function' ? n(x) : n; },
    verifyWebhook: (raw, headers) => verifyWebhook(raw, headers, WEBHOOK_SECRET)
  };
  return fake;
}
function signed(payload, { secret = WEBHOOK_SECRET, at = Date.now() } = {}) {
  const raw = JSON.stringify({ delivery_id: 'd1', event: 'transaction.' + payload.status, timestamp: new Date(at).toISOString(), payload });
  return { raw, sig: createHmac('sha256', secret).update(raw).digest('hex') };
}

test('Nylon Pay: deposits and withdrawals move the ledger only when Nylon Pay confirms', async () => {
  const fake = nylonFake();
  const api = createApi({ SUPABASE_URL: sb.url, SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', SUPABASE_ANON_KEY: 'sb_publishable_test', PAYMENTS_PROVIDER: 'nylonpay', nylonPay: fake });
  const srv = createServer((req, res) => api.handle(req, res));
  await new Promise(r => srv.listen(0, r));
  const pbase = 'http://127.0.0.1:' + srv.address().port;
  let jar = '';
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(pbase + path, { method, headers: { 'Content-Type': 'application/json', 'X-TATU': '1', Cookie: jar, ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const set = r.headers.getSetCookie(); if (set.length) jar = set.map(c => c.split(';')[0]).join('; ');
    return { status: r.status, body: await r.json() };
  };
  const hook = (payload, opts) => { const { raw, sig } = signed(payload, opts); return call('POST', '/api/payments/nylonpay/webhook', raw, { 'X-TATU': '', 'x-nylon-signature': sig }); };
  const balance = async () => (await call('GET', '/api/wallet')).body.balance;
  try {
    await call('POST', '/api/auth/register', { ...signup, full_name: 'Payer Test', phone: '0701000200' });
    const start = await balance();

    // Off until the database setting is switched on.
    let r = await call('POST', '/api/wallet/deposit', { amount: 20000 });
    assert.equal(r.status, 400); assert.match(r.body.error, /not available yet/);
    await sb.psql(`UPDATE public.settings SET value = 'true' WHERE key = 'real_money_enabled'`);
    assert.equal((await call('POST', '/api/wallet/top-up', {})).status, 400, 'no play money once real money is on');

    // Deposit: PIN prompt sent, nothing credited until the signed webhook says successful.
    fake.next = x => ({ reference: x.reference, status: 'pending', transactionId: 'tx1' });
    r = await call('POST', '/api/wallet/deposit', { amount: 20000 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'pending');
    const dep = r.body.id;
    assert.deepEqual([fake.calls[0][0], fake.calls[0][1].phone, fake.calls[0][1].amount], ['collect', '+256701000200', 20000]);
    assert.equal(await balance(), start);
    assert.equal((await call('POST', '/api/wallet/deposit', { amount: 20000 })).status, 400, 'one PIN prompt at a time');

    assert.equal((await hook({ reference: dep, status: 'successful', amount: '20000', type: 'collection', mode: 'test' }, { secret: 'wrong' })).status, 401);
    assert.equal((await hook({ reference: dep, status: 'successful', amount: '20000', type: 'collection', mode: 'test' }, { at: Date.now() - 10 * 60e3 })).status, 401, 'stale');
    assert.equal(await balance(), start);
    assert.equal((await hook({ reference: dep, status: 'successful', amount: '20000', type: 'collection', mode: 'test' })).status, 200);
    assert.equal(await balance(), start + 20000);
    await hook({ reference: dep, status: 'successful', amount: '20000', type: 'collection', mode: 'test' }); // repeated delivery
    assert.equal(await balance(), start + 20000, 'credited once');
    assert.equal((await call('GET', '/api/payments/' + dep)).body.status, 'successful');

    // A deposit reported with a different amount is held, not credited.
    fake.next = x => ({ reference: x.reference, status: 'pending' });
    const dep2 = (await call('POST', '/api/wallet/deposit', { amount: 5000 })).body.id;
    const h2 = await hook({ reference: dep2, status: 'successful', amount: '50000' }); assert.equal(h2.status, 200, JSON.stringify(h2.body));
    assert.equal((await call('GET', '/api/payments/' + dep2)).body.status, 'on_hold');
    assert.equal(await balance(), start + 20000);
    assert.equal((await call('GET', '/api/payments/' + dep2)).body.needs_review, true);

    // Withdrawal: taken from the balance at once (10% fee), returned if the payout fails.
    fake.next = x => ({ reference: x.reference, status: 'processing' });
    r = await call('POST', '/api/wallet/withdraw', { amount: 10000 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.fee, r.body.payout, r.body.status], [1000, 9000, 'processing']);
    assert.equal(fake.calls.at(-1)[1].amount, 9000);
    assert.equal(await balance(), start + 10000);
    await hook({ reference: r.body.id, status: 'failed', failureReason: 'Insufficient float', type: 'payout' });
    assert.equal(await balance(), start + 20000, 'failed payout returned in full');

    // Refused straight away: the request fails and the money goes back.
    fake.next = new NylonPayError('Phone number is not registered for mobile money', { type: 'validation', status: 400 });
    r = await call('POST', '/api/wallet/withdraw', { amount: 10000 });
    assert.equal(r.status, 400); assert.match(r.body.error, /not registered/);
    assert.equal(await balance(), start + 20000);

    // Nylon Pay unreachable: the request stays open and the status check settles it.
    fake.next = new NylonPayError('Nylon Pay could not be reached: timeout', { type: 'network' });
    r = await call('POST', '/api/wallet/withdraw', { amount: 10000 });
    assert.equal(r.body.status, 'pending');
    assert.equal(await balance(), start + 10000);
    fake.next = x => ({ reference: x.reference, status: 'successful', transactionId: 'tx9' });
    assert.equal((await call('GET', '/api/payments/' + r.body.id)).body.status, 'successful');
    assert.equal(await balance(), start + 10000);

    assert.equal((await call('POST', '/api/wallet/withdraw', { amount: 10_000_000 })).status, 400, 'more than the balance');
    assert.equal((await call('GET', '/api/wallet')).body.payments.length, 5);

    // Once real money is on, new players start at zero and play money can't be cleared any more.
    const saved = jar; jar = '';
    const fresh = await call('POST', '/api/auth/register', { ...signup, full_name: 'New Player', phone: '0701000300' });
    assert.equal(fresh.body.user.balance, 0);
    jar = saved;
    const reset = await sb.psql(`SELECT public.reset_play_money()`);
    assert.match(reset.stderr, /already on/);
  } finally {
    await sb.psql(`UPDATE public.settings SET value = 'false' WHERE key = 'real_money_enabled'`);
    srv.close();
  }
});
