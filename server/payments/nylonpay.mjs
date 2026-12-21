// Nylon Pay client (mobile money collections and payouts in UGX).
// Uses Nylon Pay's REST API: https://docs.nylonpay.com/docs/rest
// Every call is one POST to the services endpoint with { intent, service, action, payload }.
// Keys stay on the server: NYLONPAY_API_KEY (npk_...), NYLONPAY_API_SECRET (nps_...),
// NYLONPAY_WEBHOOK_SECRET (the webhook signing secret from the Nylon Pay dashboard).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';

export const DEFAULT_BASE_URL = 'https://api.nylonpay.com/api/services';
export const STATUSES = ['pending', 'processing', 'on_hold', 'successful', 'failed', 'cancelled'];

// Plain server-side HTTPS POST. Node's built-in fetch adds browser-style headers
// (sec-fetch-mode, accept-language: *) that Nylon Pay treats as a browser call and refuses
// ("This API cannot be called from a browser"), so it is not used here.
export function serverPost(url, { headers = {}, body = '', timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = (u.protocol === 'http:' ? httpRequest : httpsRequest)({ hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: 'POST',
      headers: { 'User-Agent': 'tatu-server/1.0', Accept: 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers }, timeout: timeoutMs }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json: async () => JSON.parse(text) });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

export class NylonPayError extends Error {
  constructor(message, { type = 'internal', status = 0 } = {}) { super(message); this.type = type; this.httpStatus = status; }
  // A refusal (bad number, limits, validation...) means the payment never started.
  get refused() { return ['validation', 'limit', 'account', 'duplicate', 'not_found', 'auth'].includes(this.type); }
}

// Refusals end with " -- error-type: <type>" (and sometimes " -- error-code: <code>").
function parseMessage(raw) {
  const m = /^(.*?)\s*--\s*error-type:\s*([a-z_]+)/is.exec(String(raw || ''));
  return m ? { message: m[1].trim(), type: m[2].toLowerCase() } : { message: String(raw || 'Nylon Pay refused the request'), type: 'internal' };
}

// Sandbox keys never prompt a real phone. `sandbox` (NYLONPAY_SANDBOX) tells Nylon Pay how a test
// payment should end: 'success' or 'fail' forces the result, 'pin' waits for the PIN shown on the
// Nylon Pay dashboard's phone simulator. Leave it unset with live keys: Nylon Pay rejects it there.
export function sandboxOptions(sandbox) {
  const v = String(sandbox || '').trim().toLowerCase();
  if (v === 'success' || v === 'fail') return { testOutcome: v };
  if (v === 'pin') return { prompt: 'pin' };
  return {};
}

export function createNylonPay({ apiKey, apiSecret, webhookSecret, baseUrl = DEFAULT_BASE_URL, fetchImpl = serverPost, timeoutMs = 30000, sandbox }) {
  const test = sandboxOptions(sandbox);
  if (!/^npk_/.test(apiKey || '') || !/^nps_/.test(apiSecret || '')) throw new Error('Nylon Pay keys are missing or malformed (expected npk_... and nps_...)');
  let token = null, tokenUntil = 0;

  async function post(action, payload, bearer) {
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = 'Bearer ' + bearer;
    let r;
    try {
      r = await fetchImpl(baseUrl, { method: 'POST', headers, body: JSON.stringify({ intent: 'execute', service: 'rest', action, payload }), timeoutMs });
    } catch (e) { throw new NylonPayError('Nylon Pay could not be reached: ' + e.message, { type: 'network' }); }
    let body = null; try { body = await r.json(); } catch { /* not JSON */ }
    if (!r.ok || !body || body.status === false) {
      const { message, type } = parseMessage(body && (body.message || body.error));
      throw new NylonPayError(message, { type: r.status === 401 ? 'auth' : type, status: r.status });
    }
    return body.data ?? body;
  }

  async function accessToken(force = false) {
    if (!force && token && Date.now() < tokenUntil) return token;
    const d = await post('auth', { apiKey, apiSecret });
    token = d.accessToken || d.access_token || d.token;
    if (!token) throw new NylonPayError('Nylon Pay did not return an access token', { type: 'auth' });
    tokenUntil = Date.now() + Math.max(60, (+d.expiresIn || 3600) - 120) * 1000; // renew two minutes early
    return token;
  }

  async function call(action, payload) {
    try { return await post(action, payload, await accessToken()); }
    catch (e) { if (e.type === 'auth' && e.httpStatus === 401) return post(action, payload, await accessToken(true)); throw e; }
  }

  return {
    // Sends a mobile money PIN prompt to the customer's phone.
    collect: ({ reference, amount, phone, name, description }) => call('collect-payment', {
      reference, amount, currency: 'UGX', method: 'mobileMoney', description, customer: { name, phoneNumber: phone }, metadata: { app: 'tatu' }, ...test }),
    // Sends money to the customer's phone.
    payout: ({ reference, amount, phone, name, description }) => call('make-payout', {
      reference, amount, currency: 'UGX', description, customer: { name, phoneNumber: phone },
      destination: { phone, accountHolderName: name, accountNumber: phone }, metadata: { app: 'tatu' }, ...test }),
    status: reference => call('get-status', { reference }),
    verifyWebhook: (rawBody, headers) => verifyWebhook(rawBody, headers, webhookSecret)
  };
}

// Checks a webhook: HMAC-SHA256 of the raw body with the webhook secret, sent as lowercase hex in
// x-nylon-signature, and a body timestamp no more than 5 minutes off. Returns the parsed body or null.
export function verifyWebhook(rawBody, headers, secret, now = Date.now()) {
  if (!secret || !rawBody) return null;
  const sig = String(headers['x-nylon-signature'] || '');
  if (!/^[0-9a-f]{64}$/.test(sig)) return null;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  if (!timingSafeEqual(Buffer.from(sig, 'hex'), expected)) return null;
  let body; try { body = JSON.parse(Buffer.from(rawBody).toString('utf8')); } catch { return null; }
  if (!body || typeof body !== 'object') return null;
  let ts = body.timestamp;
  if (typeof ts === 'string' && ts.trim() !== '' && Number.isFinite(+ts)) ts = +ts;
  const ms = typeof ts === 'number' ? (ts < 1e12 ? ts * 1000 : ts) : Date.parse(ts);
  if (!Number.isFinite(ms) || Math.abs(now - ms) > 300e3) return null;
  return body;
}

// Normalises a Nylon Pay transaction (from a response or a webhook payload) for api_payment_update.
export function toUpdate(reference, t, source) {
  const status = STATUSES.includes(t && t.status) ? t.status : null;
  return {
    reference, status, source,
    amount: t && t.amount != null ? String(t.amount) : undefined,
    provider_txn_id: t && (t.transactionId || t.id) ? String(t.transactionId || t.id) : undefined,
    failure_reason: t && (t.failureReason || t.statusText) ? String(t.failureReason || t.statusText) : undefined,
    mode: t && (t.mode === 'live' || t.mode === 'test') ? t.mode : undefined
  };
}
