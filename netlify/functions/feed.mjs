// Serves data/fixtures.json from Supabase, so pages always see the latest fixtures and scores.
import { getApi, env } from '../lib/shared.mjs';

export default async () => {
  const api = getApi();
  if (!api) return Response.json({ provider: null, generatedAt: 0, gameWeeks: [], fixtures: [] });
  try {
    const feed = await api.feedFromDb(+(env().MIN_FIXTURES || 20));
    return new Response(JSON.stringify(feed), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' } });
  } catch (e) {
    console.error('feed failed:', e.message);
    return Response.json({ provider: null, generatedAt: 0, gameWeeks: [], fixtures: [] }, { status: 503 });
  }
};

export const config = { path: '/data/fixtures.json' };
