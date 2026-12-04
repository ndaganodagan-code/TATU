// Every 10 minutes: fetch fixtures and scores from football-data.org and write them
// to Supabase. Supabase creates each week's six public pools once 20+ matches are known.
import { getApi, env } from '../lib/shared.mjs';
import { fetchFeed } from '../../server/sync.mjs';

export default async () => {
  const e = env();
  const api = getApi();
  if (!api || !e.FOOTBALL_PROVIDER || !e.FOOTBALL_API_KEY) { console.log('sync skipped: settings missing'); return; }
  const feed = await fetchFeed(e);
  const r = await api.syncFeed(feed);
  console.log('sync:', feed.fixtures.length, 'fixtures,', r.fixtures_created, 'new,', r.pools_created, 'pools created');
};

export const config = { schedule: '*/10 * * * *' }; // every 10 minutes (UTC; the same in every time zone)
