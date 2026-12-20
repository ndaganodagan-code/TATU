// Small HTTP helpers: JSON bodies, cookies, security headers and rate limits.

export function send(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data ?? null);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    ...extraHeaders
  });
  res.end(body);
}

export function readJson(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    if (req.method === 'GET' || req.method === 'HEAD') return resolve({});
    const type = req.headers['content-type'] || '';
    if (!type.startsWith('application/json')) return reject(Object.assign(new Error('Send JSON'), { status: 415, userFacing: true }));
    let size = 0, tooBig = false; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (tooBig) return; // drain and drop the rest; the reply closes the connection
      if (size > limit) { tooBig = true; chunks.length = 0; reject(Object.assign(new Error('Request too large'), { status: 413, userFacing: true, closeConnection: true })); }
      else chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) return;
      if (!chunks.length) return resolve({});
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(v && typeof v === 'object' ? v : {}); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400, userFacing: true })); }
    });
    req.on('error', reject);
  });
}

// Reads the body as raw bytes (for signed webhooks, whose signature covers the exact bytes).
export function readRaw(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size <= limit) chunks.push(c); });
    req.on('end', () => size > limit ? reject(Object.assign(new Error('Request too large'), { status: 413, userFacing: true })) : resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i < 0) continue;
    const k = part.slice(0, i).trim(); if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore bad cookie */ }
  }
  return out;
}

export function cookie(name, value, { maxAge, secure, path = '/api' } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=Strict`;
  if (secure) c += '; Secure';
  if (maxAge !== undefined) c += '; Max-Age=' + Math.max(0, Math.floor(maxAge));
  return c;
}

// Fixed-window rate limiter kept in memory. Good for one server process; use
// a shared store (Redis, or a Supabase table) if you run several.
export function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset <= now) hits.delete(k); }, windowMs).unref();
  return key => {
    const now = Date.now(); let h = hits.get(key);
    if (!h || h.reset <= now) { h = { count: 0, reset: now + windowMs }; hits.set(key, h); }
    h.count++;
    return { ok: h.count <= max, retryAfter: Math.ceil((h.reset - now) / 1000) };
  };
}

export function clientIp(req, trustProxy) {
  if (trustProxy) { const f = req.headers['x-forwarded-for']; if (f) return String(f).split(',')[0].trim(); }
  return req.socket.remoteAddress || 'unknown';
}
