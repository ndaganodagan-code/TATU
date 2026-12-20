// Serves the TATU site and keeps data/fixtures.json fresh.
//   node server/serve.mjs      then open http://localhost:8080
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { ROOT, loadEnv, syncAll, syncLive } from './sync.mjs';

const env = loadEnv();
// The Supabase-backed API runs only when its settings are present in server/.env.
let api = null;
if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
  const { createApi } = await import('./api/index.mjs');
  api = createApi(env);
  console.log('Supabase API on: players sign up and log in with phone number and password.');
  if ((env.PAYMENTS_PROVIDER || '').toLowerCase() === 'nylonpay') {
    console.log('Nylon Pay payments on: open requests are re-checked every 5 minutes.');
    setInterval(() => api.reconcilePayments().catch(e => console.error('payment check failed:', e.message)), 5 * 60e3).unref();
  }
} else {
  console.log('Supabase is not configured: the site runs as an in-browser demo. See docs/BACKEND.md.');
}
const PORT = +(env.PORT || 8080);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.md': 'text/plain; charset=utf-8' };

createServer(async (req, res) => {
  if (req.url.startsWith('/api/')) {
    if (api) return api.handle(req, res);
    if (req.url === '/api/config') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end('{"backend":null}'); }
    res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"Backend not configured"}');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(ROOT) || /[\\/](server|\.git)([\\/]|$)/.test(file.slice(ROOT.length))) { res.writeHead(404); return res.end('Not found'); }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': p.startsWith('/data/') ? 'no-store' : 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
    res.end(body);
  } catch { res.writeHead(404); res.end('Not found'); }
}).listen(PORT, () => console.log('TATU running at http://localhost:' + PORT));

if (!env.FOOTBALL_PROVIDER || !env.FOOTBALL_API_KEY) {
  console.log('No football data provider configured: the site runs on clearly labelled sample data.');
} else {
  const fullEvery = +(env.SYNC_FULL_MINUTES || 60) * 60e3;
  const liveEvery = +(env.SYNC_LIVE_SECONDS || 120) * 1e3;
  // Each sync also goes into Supabase, which creates the week's public pools.
  const toDb = feed => api ? api.syncFeed(feed).then(r => r.pools_created && console.log('Created', r.pools_created, 'public pools')) : null;
  const full = () => syncAll(env).then(f => { console.log(new Date().toISOString(), 'full sync:', f.fixtures.length, 'fixtures'); return toDb(f); }).catch(e => console.error('full sync failed:', e.message));
  const live = () => syncLive(env).then(r => { if (!r) return; if (r.liveCount) console.log(new Date().toISOString(), 'live:', r.liveCount, 'matches'); return toDb(r.feed); }).catch(e => console.error('live sync failed:', e.message));
  full(); setInterval(full, fullEvery); setInterval(live, liveEvery);
}
