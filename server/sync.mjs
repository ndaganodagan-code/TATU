// TATU football data sync. Node 18+, no dependencies.
//   node server/sync.mjs          one sync, writes data/fixtures.json
//   node server/serve.mjs         serves the site and keeps syncing
// Settings come from server/.env (copy .env.example). Keys never reach the browser.
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'data', 'fixtures.json');
const DAY = 86400e3, EAT = 3 * 3600e3;

export function loadEnv() {
  const p = join(HERE, '.env');
  if (existsSync(p)) for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return process.env;
}

async function provider(env) {
  const name = (env.FOOTBALL_PROVIDER || '').toLowerCase();
  if (name === 'api-football') return { name: 'API-Football', mod: await import('./providers/api-football.mjs') };
  if (name === 'football-data') return { name: 'football-data.org', mod: await import('./providers/football-data.mjs') };
  throw new Error('Set FOOTBALL_PROVIDER to api-football or football-data in server/.env');
}

function leaguesFrom(env, defaults) {
  if (!env.LEAGUES) return defaults;
  const out = {};
  for (const part of env.LEAGUES.split(',')) { const [id, ...name] = part.split(':'); if (id.trim()) out[id.trim()] = name.join(':').trim() || defaults[id.trim()] || id.trim(); }
  return out;
}

const ymd = ts => new Date(ts).toISOString().slice(0, 10);

// A TATU game week runs Tuesday 00:00 to Monday 23:59 EAT, so each weekend sits in one week.
function weekStart(ts) {
  const d = new Date(ts + EAT); const dow = d.getUTCDay(); // 0 Sun .. 6 Sat
  const back = (dow + 5) % 7; // days since Tuesday
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back) - EAT;
}

export function buildFeed(fixtures, providerName, minFixtures) {
  const weeks = new Map();
  for (const f of fixtures) {
    const ws = weekStart(f.kickoff);
    if (!weeks.has(ws)) weeks.set(ws, []);
    weeks.get(ws).push(f);
  }
  const gameWeeks = [...weeks.entries()].sort((a, b) => a[0] - b[0]).map(([ws, list]) => {
    const label = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Kampala', day: 'numeric', month: 'short' }).format(ws);
    return { id: 'w' + ymd(ws + EAT).replace(/-/g, ''), name: 'Week of ' + label, startsAt: ws, endsAt: ws + 7 * DAY - 1, fixtureCount: list.length, meetsMinimum: list.length >= minFixtures };
  });
  return {
    provider: providerName,
    generatedAt: Date.now(),
    note: 'Fixtures and scores from ' + providerName + '. Results stay unconfirmed until a TATU admin confirms them.',
    gameWeeks,
    fixtures: fixtures.map(f => ({ ...f, gwId: 'w' + ymd(weekStart(f.kickoff) + EAT).replace(/-/g, '') })).sort((a, b) => a.kickoff - b.kickoff)
  };
}

function write(feed) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT + '.tmp', JSON.stringify(feed));
  renameSync(OUT + '.tmp', OUT);
}

// Fetches fixtures from the provider and builds the feed, without writing anything.
export async function fetchFeed(env = loadEnv()) {
  const { name, mod } = await provider(env);
  const key = env.FOOTBALL_API_KEY; if (!key) throw new Error('FOOTBALL_API_KEY is missing in server/.env');
  const leagues = leaguesFrom(env, mod.DEFAULT_LEAGUES);
  const now = Date.now();
  const back = +(env.DAYS_BACK || 10), ahead = +(env.DAYS_AHEAD || 14);
  const y = new Date(now).getUTCFullYear(), mth = new Date(now).getUTCMonth() + 1;
  const season = env.SEASON || (mth >= 7 ? y : y - 1); // European season start year
  const fixtures = await mod.fetchFixtures({ key, leagues, season, from: ymd(now - back * DAY), to: ymd(now + ahead * DAY) });
  return buildFeed(fixtures, name, +(env.MIN_FIXTURES || 20));
}

export async function syncAll(env = loadEnv()) {
  const feed = await fetchFeed(env);
  write(feed);
  return feed;
}

// Cheap live-score refresh: one request, merged into the existing feed file.
export async function syncLive(env = loadEnv()) {
  const { mod } = await provider(env);
  const leagues = leaguesFrom(env, mod.DEFAULT_LEAGUES);
  const live = await mod.fetchLive({ key: env.FOOTBALL_API_KEY, leagues });
  if (!existsSync(OUT)) return null;
  const feed = JSON.parse(readFileSync(OUT, 'utf8'));
  const byRef = new Map(live.map(f => [f.providerRef, f]));
  feed.fixtures = feed.fixtures.map(f => byRef.has(f.providerRef) ? { ...f, ...byRef.get(f.providerRef), gwId: f.gwId } : f);
  feed.generatedAt = Date.now();
  write(feed);
  return { feed, liveCount: live.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  syncAll().then(f => console.log(`Wrote ${f.fixtures.length} fixtures in ${f.gameWeeks.length} weeks from ${f.provider} to data/fixtures.json`))
    .catch(e => { console.error('Sync failed:', e.message); process.exit(1); });
}
