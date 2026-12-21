// Shared setup for TATU's Vercel functions. Settings come from the project's
// environment variables (Vercel > Project > Settings > Environment Variables).
// Files whose names start with "_" are not functions themselves.
import { getApi, env, toNode } from '../netlify/lib/shared.mjs';

export { getApi, env };

// The visitor's address, as Vercel's edge saw it.
export function ipOf(req) {
  const real = req.headers.get('x-real-ip');
  if (real) return real.trim();
  const f = req.headers.get('x-forwarded-for');
  return f ? f.split(',')[0].trim() : 'unknown';
}

// Runs the Node-style API handler. vercel.json rewrites /api/<path> to /api/main?__path=<path>,
// so the original path is rebuilt here before the request reaches the router.
export async function handleApi(req) {
  const api = getApi();
  const url = new URL(req.url);
  const p = url.searchParams.get('__path');
  if (p !== null) { url.pathname = '/api/' + p.replace(/^\/+/, ''); url.searchParams.delete('__path'); }
  if (!api) {
    if (url.pathname === '/api/config') return Response.json({ backend: null });
    return Response.json({ error: 'The TATU server is not configured yet' }, { status: 503 });
  }
  const init = { method: req.method, headers: req.headers };
  if (req.method !== 'GET' && req.method !== 'HEAD') init.body = await req.arrayBuffer();
  return toNode(api.handle, new Request(url, init), ipOf(req));
}

// Scheduled jobs only run when called with the CRON_SECRET (sent by Vercel Cron
// and by the GitHub Actions schedule in .github/workflows/schedules.yml).
export function cronAllowed(req) {
  const secret = process.env.CRON_SECRET;
  return !!secret && req.headers.get('authorization') === 'Bearer ' + secret;
}
