/* Connects the site to the TATU API (server/api) when it is running with Supabase.
   Without it, the site stays a fully in-browser demo. Sessions are HttpOnly
   cookies set by the server, so no token is ever readable from page scripts. */
(function () {
  const WP = window.WP;
  const call = async (method, path, body) => {
    const r = await fetch(path, {
      method, credentials: 'same-origin',
      headers: body !== undefined || method !== 'GET' ? { 'Content-Type': 'application/json', 'X-TATU': '1' } : {},
      body: body !== undefined ? JSON.stringify(body) : method !== 'GET' ? '{}' : undefined
    });
    let data = null; try { data = await r.json(); } catch (e) {}
    if (!r.ok) throw Object.assign(new Error((data && data.error) || 'Something went wrong. Please try again.'), { userFacing: true, status: r.status, field: data && data.field });
    return data;
  };
  const backend = WP.backend = {
    enabled: false,
    call,
    ready: (location.protocol.startsWith('http') ? fetch('/api/config', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null) : Promise.resolve(null))
      .then(cfg => { backend.enabled = !!(cfg && cfg.backend); backend.config = cfg; return backend.enabled; })
      .catch(() => false),
    async register(form) { const r = await call('POST', '/api/auth/register', form); WP.api.adoptAccount(r.user); return r.user; },
    async login(phone, password) { const r = await call('POST', '/api/auth/login', { phone, password }); WP.api.adoptAccount(r.user); return r.user; },
    async logout() { try { await call('POST', '/api/auth/logout'); } catch (e) {} WP.api.signOut(); }
  };
  // Keep the page's signed-in state in step with the server session.
  const pageReady = new Promise(r => document.readyState === 'complete' ? r() : window.addEventListener('load', r));
  Promise.all([backend.ready, pageReady]).then(async ([on]) => {
    if (!on || !WP.db) return;
    const me = WP.q.me();
    try {
      const r = await call('GET', '/api/auth/session');
      if (r.user) { WP.api.adoptAccount(r.user); if (!me || me.id !== r.user.id) WP.refresh && WP.refresh(); }
      else if (me) { WP.api.signOut(); WP.refresh && WP.refresh(); }
    } catch (e) { /* server unreachable: keep the page as it is */ }
  });
})();
