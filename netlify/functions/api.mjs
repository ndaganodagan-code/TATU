// TATU API on Netlify: every /api/* request goes to the same handler the local server uses.
import { getApi, toNode } from '../lib/shared.mjs';

export default async (req, context) => {
  const api = getApi();
  if (!api) {
    if (new URL(req.url).pathname === '/api/config') return Response.json({ backend: null });
    return Response.json({ error: 'The TATU server is not configured yet' }, { status: 503 });
  }
  return toNode(api.handle, req, context.ip);
};

export const config = { path: '/api/*' };
