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
