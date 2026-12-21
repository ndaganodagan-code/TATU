// Shared setup for TATU's Netlify functions. Settings come from the site's
// environment variables (Netlify > Site configuration > Environment variables).
import { Readable } from 'node:stream';
import { createApi } from '../../server/api/index.mjs';

const KEYS = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY', 'FOOTBALL_PROVIDER', 'FOOTBALL_API_KEY', 'LEAGUES', 'SEASON',
  'DAYS_BACK', 'DAYS_AHEAD', 'MIN_FIXTURES', 'AUTH_IDENTITY', 'PHONE_LOGIN_DOMAIN', 'MIN_AGE', 'WITHDRAWAL_FEE_BPS', 'COOKIE_SECURE',
  'LOGIN_LIMIT_PER_IP', 'LOGIN_LIMIT_PER_PHONE', 'REGISTER_LIMIT_PER_IP',
  'PAYMENTS_PROVIDER', 'NYLONPAY_API_KEY', 'NYLONPAY_API_SECRET', 'NYLONPAY_WEBHOOK_SECRET', 'NYLONPAY_BASE_URL', 'NYLONPAY_SANDBOX'];

export function env() {
  const out = {};
  for (const k of KEYS) { const v = (globalThis.Netlify ? Netlify.env.get(k) : undefined) ?? process.env[k]; if (v !== undefined && v !== '') out[k] = v; }
  // The live site's key was saved as FOOTBAL_API_KEY (one L); accept that spelling too.
  if (!out.FOOTBALL_API_KEY) {
    const v = (globalThis.Netlify ? Netlify.env.get('FOOTBAL_API_KEY') : undefined) ?? process.env.FOOTBAL_API_KEY;
    if (v) out.FOOTBALL_API_KEY = v;
  }
  if (!out.COOKIE_SECURE) out.COOKIE_SECURE = 'true'; // Netlify always serves https
  return out;
}

let api;
export function getApi() {
  if (api) return api;
  const e = env();
  if (!e.SUPABASE_URL || !e.SUPABASE_SERVICE_ROLE_KEY) return null;
  return (api = createApi(e));
}

// Runs the Node-style API handler for a web Request and returns a web Response.
export async function toNode(handler, req, ip) {
  const url = new URL(req.url);
  const body = req.method === 'GET' || req.method === 'HEAD' ? null : Buffer.from(await req.arrayBuffer());
  const nreq = Readable.from(body && body.length ? [body] : []);
  nreq.method = req.method;
  nreq.url = url.pathname + url.search;
  nreq.headers = Object.fromEntries([...req.headers].map(([k, v]) => [k.toLowerCase(), v]));
  nreq.socket = { remoteAddress: ip || 'unknown' };
  return new Promise((resolve, reject) => {
    const headers = new Headers(); let status = 200;
    const res = {
      setHeader(k, v) { if (Array.isArray(v)) { headers.delete(k); v.forEach(x => headers.append(k, x)); } else headers.set(k, String(v)); },
      writeHead(s, h = {}) { status = s; for (const [k, v] of Object.entries(h)) headers.set(k, String(v)); },
      end(b) { resolve(new Response(b === undefined || b === null ? null : b, { status, headers })); }
    };
    Promise.resolve(handler(nreq, res)).catch(reject);
  });
}
