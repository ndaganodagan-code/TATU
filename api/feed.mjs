// Serves /data/fixtures.json from Supabase (vercel.json rewrites it here),
// so pages always see the latest fixtures and scores.
import { getApi, env } from './_shared.mjs';

const empty = { provider: null, generatedAt: 0, gameWeeks: [], fixtures: [] };

export async function GET() {
  const api = getApi();
  if (!api) return Response.json(empty);
  try {
    const feed = await api.feedFromDb(+(env().MIN_FIXTURES || 20));
    return new Response(JSON.stringify(feed), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' } });
  } catch (e) {
    console.error('feed failed:', e.message);
    return Response.json(empty, { status: 503 });
  }
}
