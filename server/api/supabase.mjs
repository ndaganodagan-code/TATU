// Thin Supabase client using fetch only (Node 18+, no npm packages).
// Talks to Supabase Auth (GoTrue) and calls the api_* database functions
// through PostgREST. The service-role key stays on this server.

export class SupabaseError extends Error {
  constructor(message, { status = 500, code = '', userFacing = false } = {}) {
    super(message); this.status = status; this.code = code; this.userFacing = userFacing;
  }
}

export function createSupabase({ url, serviceKey, anonKey }) {
  if (!url || !serviceKey) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in server/.env');
  const base = url.replace(/\/+$/, '');
  // Legacy keys are JWTs and go in Authorization too. New sb_secret_/sb_publishable_
  // keys go only in the apikey header; the Supabase gateway handles the rest.
  const headersFor = (key, bearer) => {
    const h = { apikey: key, 'Content-Type': 'application/json' };
    if (bearer) h.Authorization = 'Bearer ' + bearer;
    else if (key.startsWith('eyJ')) h.Authorization = 'Bearer ' + key;
    return h;
  };
  const publicKey = anonKey || serviceKey;

  async function request(path, { method = 'GET', key = serviceKey, bearer, body, timeoutMs = 10000 } = {}) {
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(base + path, { method, headers: headersFor(key, bearer), body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal });
    } catch (e) {
      throw new SupabaseError('Could not reach Supabase: ' + (e.name === 'AbortError' ? 'timed out' : e.message), { status: 503 });
    } finally { clearTimeout(timer); }
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
    if (!res.ok) {
      const msg = (data && (data.msg || data.message || data.error_description || data.error)) || ('HTTP ' + res.status);
      // Messages raised by TATU's own database functions carry HINT 'tatu' and are safe to show players.
      const userFacing = !!(data && data.hint === 'tatu');
      throw new SupabaseError(msg, { status: userFacing ? 400 : res.status, code: (data && (data.error_code || data.code)) || '', userFacing });
    }
    return data;
  }

  return {
    // Each api_* function takes one JSONB parameter named p, so arguments are wrapped as { p: ... }.
    select: pathAndQuery => request('/rest/v1/' + pathAndQuery),
    rpc: (fn, args) => request('/rest/v1/rpc/' + fn, { method: 'POST', body: { p: args } }),
    auth: {
      createUser: attrs => request('/auth/v1/admin/users', { method: 'POST', body: attrs }),
      deleteUser: id => request('/auth/v1/admin/users/' + encodeURIComponent(id), { method: 'DELETE' }),
      updateUser: (id, attrs) => request('/auth/v1/admin/users/' + encodeURIComponent(id), { method: 'PUT', body: attrs }),
      signInWithPassword: creds => request('/auth/v1/token?grant_type=password', { method: 'POST', key: publicKey, body: creds }),
      refresh: refreshToken => request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', key: publicKey, body: { refresh_token: refreshToken } }),
      getUser: accessToken => request('/auth/v1/user', { key: publicKey, bearer: accessToken }),
      signOut: accessToken => request('/auth/v1/logout?scope=local', { method: 'POST', key: publicKey, bearer: accessToken })
    }
  };
}
