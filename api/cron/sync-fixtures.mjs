// Every 10 minutes: fetch fixtures and scores from football-data.org and write them
// to Supabase. Supabase creates each week's six public pools once 20+ matches are known.
import { getApi, env, cronAllowed } from '../_shared.mjs';
import { fetchFeed } from '../../server/sync.mjs';

export const maxDuration = 60;

export async function GET(req) {
  if (!cronAllowed(req)) return Response.json({ error: 'Not allowed' }, { status: 401 });
  const e = env();
  const api = getApi();
  const missing = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'FOOTBALL_PROVIDER', 'FOOTBALL_API_KEY'].filter(k => !e[k]);
  if (!api || missing.length) {
    console.error('sync skipped: missing settings:', missing.join(', '));
    return Response.json({ ok: false, missing }, { status: 500 });
  }
  const feed = await fetchFeed(e);
  const r = await api.syncFeed(feed);
  console.log('sync:', feed.fixtures.length, 'fixtures,', r.fixtures_created, 'new,', r.pools_created, 'pools created');
  return Response.json({ ok: true, fixtures: feed.fixtures.length, created: r.fixtures_created, pools: r.pools_created });
}
