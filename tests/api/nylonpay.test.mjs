// Nylon Pay client: request shape, token reuse, refusals and webhook checks (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createNylonPay, verifyWebhook, toUpdate, NylonPayError } from '../../server/payments/nylonpay.mjs';

function fakeFetch(replies) {
  const sent = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body); sent.push({ url, headers: init.headers, body });
    const r = replies[body.action]; const [status, json] = typeof r === 'function' ? r(body) : r;
    return { ok: status < 400, status, json: async () => json };
  };
  f.sent = sent; return f;
}

test('signs in once, then collects with the bearer token', async () => {
  const f = fakeFetch({ auth: [200, { status: true, data: { accessToken: 'tok1', expiresIn: 3600 } }],
    'collect-payment': b => [200, { status: true, data: { reference: b.payload.reference, status: 'pending', transactionId: 't1' } }] });
  const np = createNylonPay({ apiKey: 'npk_test_x', apiSecret: 'nps_test_y', fetchImpl: f });
  const ref = '11db1c21-7f43-490c-b76e-485baa326edf';
  const t = await np.collect({ reference: ref, amount: 20000, phone: '+256701000200', name: 'Payer Test', description: 'TATU wallet deposit' });
  await np.collect({ reference: ref, amount: 20000, phone: '+256701000200', name: 'Payer Test', description: 'again' });
  assert.equal(f.sent.filter(s => s.body.action === 'auth').length, 1);
  const c = f.sent[1];
  assert.equal(c.url, 'https://api.nylonpay.com/api/services');
  assert.deepEqual([c.body.intent, c.body.service], ['execute', 'rest']);
  assert.equal(c.headers.Authorization, 'Bearer tok1');
  assert.deepEqual([c.body.payload.currency, c.body.payload.customer.phoneNumber, c.body.payload.reference], ['UGX', '+256701000200', ref]);
  assert.deepEqual(toUpdate(ref, t, 'start'), { reference: ref, status: 'pending', source: 'start', amount: undefined, provider_txn_id: 't1', failure_reason: undefined, mode: undefined });
});

test('refusals carry their error type', async () => {
  const f = fakeFetch({ auth: [200, { data: { accessToken: 'tok', expiresIn: 3600 } }],
    'make-payout': [400, { status: false, message: 'Amount below minimum -- error-type: validation' }] });
  const np = createNylonPay({ apiKey: 'npk_test_x', apiSecret: 'nps_test_y', fetchImpl: f });
  await assert.rejects(np.payout({ reference: 'r', amount: 10, phone: '+256701000200', name: 'X' }),
    e => e instanceof NylonPayError && e.type === 'validation' && e.refused && e.message === 'Amount below minimum');
  assert.throws(() => createNylonPay({ apiKey: 'bad', apiSecret: 'nps_x' }), /malformed/);
});

test('webhooks need the right signature and a fresh timestamp', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const raw = JSON.stringify({ event: 'transaction.successful', timestamp: '2026-12-20T11:58:00Z', payload: { reference: 'r', status: 'successful' } });
  const sig = createHmac('sha256', 'sec').update(raw).digest('hex');
  assert.equal(verifyWebhook(Buffer.from(raw), { 'x-nylon-signature': sig }, 'sec', now).payload.status, 'successful');
  assert.equal(verifyWebhook(Buffer.from(raw), { 'x-nylon-signature': sig.toUpperCase() }, 'sec', now), null);
  assert.equal(verifyWebhook(Buffer.from(raw), { 'x-nylon-signature': sig }, 'other', now), null);
  assert.equal(verifyWebhook(Buffer.from(raw + ' '), { 'x-nylon-signature': sig }, 'sec', now), null);
  assert.equal(verifyWebhook(Buffer.from(raw), { 'x-nylon-signature': sig }, 'sec', now + 10 * 60e3), null);
});

test('calls Nylon Pay as a server: no browser-style headers', async () => {
  const { createServer } = await import('node:http');
  let seen;
  const srv = createServer((req, res) => { seen = req.headers; req.resume(); req.on('end', () => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ status: true, data: { accessToken: 't', expiresIn: 3600, status: 'pending' } })); }); });
  await new Promise(r => srv.listen(0, r));
  const np = createNylonPay({ apiKey: 'npk_test_x', apiSecret: 'nps_test_y', baseUrl: 'http://127.0.0.1:' + srv.address().port + '/api/services' });
  assert.equal((await np.status('r1')).status, 'pending'); // default transport: serverPost
  srv.close();
  for (const h of Object.keys(seen)) assert.ok(!/^sec-fetch|^origin$|^referer$/.test(h), 'browser header sent: ' + h);
  assert.equal(seen['accept-language'], undefined);
  assert.equal(seen['user-agent'], 'tatu-server/1.0');
});

test('sandbox setting adds the test options, and nothing when unset', async () => {
  const { sandboxOptions } = await import('../../server/payments/nylonpay.mjs');
  assert.deepEqual(sandboxOptions('success'), { testOutcome: 'success' });
  assert.deepEqual(sandboxOptions(' PIN '), { prompt: 'pin' });
  assert.deepEqual(sandboxOptions(undefined), {});
  assert.deepEqual(sandboxOptions('yes'), {});
  const mk = sandbox => { const f = fakeFetch({ auth: [200, { data: { accessToken: 't', expiresIn: 3600 } }], 'collect-payment': [200, { data: { status: 'pending' } }], 'make-payout': [200, { data: { status: 'pending' } }] });
    return [createNylonPay({ apiKey: 'npk_test_x', apiSecret: 'nps_test_y', fetchImpl: f, sandbox }), f]; };
  let [np, f] = mk('success');
  await np.collect({ reference: 'r', amount: 1000, phone: '+256701000200', name: 'X' });
  await np.payout({ reference: 'r2', amount: 5000, phone: '+256701000200', name: 'X' });
  assert.equal(f.sent[1].body.payload.testOutcome, 'success');
  assert.equal(f.sent[2].body.payload.testOutcome, 'success');
  [np, f] = mk(undefined);
  await np.collect({ reference: 'r', amount: 1000, phone: '+256701000200', name: 'X' });
  assert.ok(!('testOutcome' in f.sent[1].body.payload) && !('prompt' in f.sent[1].body.payload));
});
