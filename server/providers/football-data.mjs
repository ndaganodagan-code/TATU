// football-data.org v4. Docs: https://docs.football-data.org/general/v4/
// Key goes in the X-Auth-Token header. The free tier covers 12 competitions with
// delayed scores; live scores need their paid add-on.
const BASE = 'https://api.football-data.org/v4';

export const DEFAULT_LEAGUES = {
  PL: 'Premier League', PD: 'La Liga', SA: 'Serie A', BL1: 'Bundesliga', FL1: 'Ligue 1',
  DED: 'Eredivisie', PPL: 'Primeira Liga', ELC: 'Championship', CL: 'UEFA Champions League'
};

const STATUS = { SCHEDULED: 'scheduled', TIMED: 'scheduled', IN_PLAY: 'live', PAUSED: 'live', SUSPENDED: 'live', FINISHED: 'final', AWARDED: 'final', POSTPONED: 'postponed', CANCELLED: 'cancelled' };

function normalise(m, leagues) {
  const status = STATUS[m.status] || 'scheduled', sc = m.score || {};
  // fullTime includes extra time when duration is not REGULAR; use regularTime then.
  const ninety = sc.duration && sc.duration !== 'REGULAR' ? sc.regularTime : sc.fullTime;
  const result90 = status === 'final' && m.status !== 'AWARDED' && ninety && ninety.home != null ? { home: ninety.home, away: ninety.away } : null;
  return {
    providerRef: 'fd:' + m.id,
    league: leagues[m.competition.code] || m.competition.name,
    // The competition's own round (Premier League matchweek, La Liga jornada...). Null for knockout ties.
    matchday: Number.isInteger(m.matchday) ? m.matchday : null,
    home: m.homeTeam.name || m.homeTeam.shortName,
    away: m.awayTeam.name || m.awayTeam.shortName,
    venue: m.venue || '',
    kickoff: Date.parse(m.utcDate),
    status,
    statusNote: m.status === 'AWARDED' ? 'Awarded by the competition: admin must decide the outcome' : '',
    live: status === 'live' && sc.fullTime ? { home: sc.fullTime.home, away: sc.fullTime.away, minute: m.minute || null } : null,
    result90
  };
}

// The API allows at most 10 days per request, so long ranges are split into chunks.
// Days at a request's edges went missing in production (every 5 Dec 2026 match was
// absent although it was dateTo of one request and dateFrom of the next), so each
// request reaches one day past both ends of its chunk: every day sits strictly inside
// a request, whichever way the API treats dateFrom and dateTo. Chunks are 7 days, so a
// request spans 9. Matches are de-duplicated by id.
export async function fetchFixtures({ key, from, to, leagues }) {
  const DAY = 86400e3, out = new Map();
  const d = t => new Date(t).toISOString().slice(0, 10);
  for (let start = Date.parse(from); start <= Date.parse(to); start += 7 * DAY) {
    const end = Math.min(start + 6 * DAY, Date.parse(to));
    const r = await fetch(`${BASE}/matches?competitions=${Object.keys(leagues).join(',')}&dateFrom=${d(start - DAY)}&dateTo=${d(end + DAY)}`, { headers: { 'X-Auth-Token': key } });
    if (!r.ok) throw new Error('football-data.org HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
    for (const m of (await r.json()).matches || []) out.set(m.id, normalise(m, leagues));
  }
  return [...out.values()];
}

export async function fetchLive({ key, leagues }) {
  const r = await fetch(`${BASE}/matches?competitions=${Object.keys(leagues).join(',')}&status=LIVE`, { headers: { 'X-Auth-Token': key } });
  if (!r.ok) throw new Error('football-data.org HTTP ' + r.status);
  return ((await r.json()).matches || []).map(m => normalise(m, leagues));
}
