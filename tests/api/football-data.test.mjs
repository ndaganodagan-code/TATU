// Days on a request's edge went missing in production, so every day in the range must
// fall strictly inside some request (after its dateFrom and before its dateTo), and no
// request may span more than 10 days.
import test from 'node:test';
import assert from 'node:assert';
import { fetchFixtures } from '../../server/providers/football-data.mjs';

test('football-data requests cover every day, including chunk ends', async () => {
  const ranges = [], real = globalThis.fetch;
  globalThis.fetch = async u => { const q = new URL(u).searchParams; ranges.push([q.get('dateFrom'), q.get('dateTo')]); return { ok: true, json: async () => ({ matches: [] }) }; };
  try { await fetchFixtures({ key: 'k', from: '2026-11-26', to: '2026-12-20', leagues: { PL: 'Premier League' } }); }
  finally { globalThis.fetch = real; }
  const DAY = 86400e3;
  for (let t = Date.parse('2026-11-26'); t <= Date.parse('2026-12-20'); t += DAY) {
    const day = new Date(t).toISOString().slice(0, 10);
    assert.ok(ranges.some(([f, to]) => f < day && day < to), 'day not fetched: ' + day);
  }
  for (const [f, to] of ranges) assert.ok((Date.parse(to) - Date.parse(f)) / DAY <= 10, 'range too long: ' + f + '..' + to);
});
