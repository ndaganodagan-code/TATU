// A stand-in for Supabase used by the API tests: Auth endpoints in memory,
// /rest/v1/rpc/* executed against a local PostgreSQL database with psql.
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

function psql(sql, vars = {}) {
  return new Promise(resolve => {
    const args = ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', process.env.TATU_TEST_DB || 'tatu_test'];
    for (const [k, v] of Object.entries(vars)) args.push('-v', `${k}=${v}`);
    const child = execFile('psql', args, (err, stdout, stderr) => resolve({ err, stdout, stderr }));
    child.stdin.end(sql);
  });
}

export function startMockSupabase() {
  const users = new Map(); const tokens = new Map(); const refresh = new Map();
  const session = u => {
    const at = 'at-' + randomUUID(), rt = 'rt-' + randomUUID();
    tokens.set(at, u.id); refresh.set(rt, u.id);
    return { access_token: at, refresh_token: rt, expires_in: 3600, user: { id: u.id } };
  };
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    const url = new URL(req.url, 'http://x');
    const out = (s, d) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (!req.headers.apikey) return out(401, { message: 'No API key' });
    const bearer = (req.headers.authorization || '').replace('Bearer ', '');
    if (url.pathname === '/auth/v1/admin/users' && req.method === 'POST') {
      const login = body.email || body.phone;
      if ([...users.values()].some(u => u.login === login)) return out(422, { code: 422, error_code: 'email_exists', msg: 'A user with this email address has already been registered' });
      const u = { id: randomUUID(), login, password: body.password };
      users.set(u.id, u);
      await psql(`INSERT INTO auth.users (id, email) VALUES (:'id', :'login')`, { id: u.id, login });
      return out(200, { id: u.id });
    }
    let m;
    if ((m = /^\/auth\/v1\/admin\/users\/(.+)$/.exec(url.pathname))) {
      const u = users.get(m[1]); if (!u) return out(404, { msg: 'User not found' });
      if (req.method === 'DELETE') { users.delete(u.id); await psql(`DELETE FROM auth.users WHERE id = :'id'`, { id: u.id }); return out(200, {}); }
      if (req.method === 'PUT') { if (body.password) u.password = body.password; return out(200, { id: u.id }); }
    }
    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password') {
        const u = [...users.values()].find(x => x.login === (body.email || body.phone));
        if (!u || u.password !== body.password) return out(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
        return out(200, session(u));
      }
      const id = refresh.get(body.refresh_token); if (!id) return out(400, { error_description: 'Invalid Refresh Token' });
      refresh.delete(body.refresh_token); return out(200, session(users.get(id)));
    }
    if (url.pathname === '/auth/v1/user') { const id = tokens.get(bearer); return id ? out(200, { id }) : out(401, { msg: 'invalid JWT' }); }
    if (url.pathname.startsWith('/auth/v1/logout')) { tokens.delete(bearer); return out(204, {}); }
    if ((m = /^\/rest\/v1\/rpc\/(api_[a-z_]+)$/.exec(url.pathname))) {
      // Like PostgREST: the body's keys must match the function's parameter names (here just p).
      if (Object.keys(body).join() !== 'p') return out(404, { code: 'PGRST202', message: 'Could not find the function public.' + m[1] + ' with the given parameters' });
      const r = await psql(`SET ROLE service_role; SELECT public.${m[1]}(:'body'::jsonb);`, { body: JSON.stringify(body.p) });
      if (r.err) {
        const msg = (/ERROR:\s+(.*)/.exec(r.stderr) || [])[1] || r.stderr;
        const hint = (/HINT:\s+(.*)/.exec(r.stderr) || [])[1] || null;
        return out(400, { code: 'P0001', message: msg, hint });
      }
      return out(200, r.stdout.trim() ? JSON.parse(r.stdout.trim()) : null);
    }
    // Minimal table reads (select columns only; filters are ignored by this mock).
    if (req.method === 'GET' && (m = /^\/rest\/v1\/([a-z_]+)$/.exec(url.pathname))) {
      const cols = (url.searchParams.get('select') || '*').split(',').filter(c => /^[a-z_*]+$/.test(c)).join(',');
      const r = await psql(`SELECT coalesce(json_agg(t), '[]') FROM (SELECT ${cols} FROM public.${m[1]}) t`);
      return r.err ? out(400, { message: r.stderr }) : out(200, JSON.parse(r.stdout.trim()));
    }
    out(404, { message: 'mock: unknown ' + req.method + ' ' + url.pathname });
  });
  return new Promise(r => server.listen(0, () => r({ url: 'http://127.0.0.1:' + server.address().port, close: () => server.close(), psql })));
}
