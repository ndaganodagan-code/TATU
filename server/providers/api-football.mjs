// API-Football (api-sports.io) v3. Docs: https://www.api-football.com/documentation-v3
// Key goes in the x-apisports-key header. Keep it in server/.env, never in the browser.
const BASE = 'https://v3.football.api-sports.io';

// Default competitions (API-Football league ids). Check ids in your dashboard:
// https://dashboard.api-football.com/soccer/ids/leagues
export const DEFAULT_LEAGUES = {
  39: 'Premier League', 140: 'La Liga', 135: 'Serie A', 78: 'Bundesliga', 61: 'Ligue 1',
  88: 'Eredivisie', 94: 'Primeira Liga', 40: 'Championship', 2: 'UEFA Champions League', 3: 'UEFA Europa League'
};

const STATUS = {
  TBD: 'scheduled', NS: 'scheduled',
  '1H': 'live', HT: 'live', '2H': 'live', ET: 'live', BT: 'live', P: 'live', LIVE: 'live', INT: 'live', SUSP: 'live',
  FT: 'final', AET: 'final', PEN: 'final', AWD: 'final', WO: 'final',
  PST: 'postponed', CANC: 'cancelled', ABD: 'abandoned'
};

async function get(path, key) {
  const r = await fetch(BASE + path, { headers: { 'x-apisports-key': key } });
  if (!r.ok) throw new Error('API-Football HTTP ' + r.status);
  const j = await r.json();
  const errs = j.errors && (Array.isArray(j.errors) ? j.errors : Object.values(j.errors));
  if (errs && errs.length) throw new Error('API-Football: ' + errs.join('; '));
  return j.response || [];
}

// "Regular Season - 15" or "League Stage - 5" -> 15 / 5. Knockout rounds ("Round of 16", "Final") -> null.
export function roundNumber(round) {
  const r = /\s-\s(\d+)$/.exec(String(round || ''));
  return r ? +r[1] : null;
}

function normalise(m, leagues) {
  const s = m.fixture.status.short, status = STATUS[s] || 'scheduled';
  const ft = m.score && m.score.fulltime; // score at the end of 90 minutes + stoppage
  const result90 = status === 'final' && !['AWD', 'WO'].includes(s) && ft && ft.home != null ? { home: ft.home, away: ft.away } : null;
  return {
    providerRef: 'apif:' + m.fixture.id,
    league: leagues[m.league.id] || m.league.name,
    matchday: roundNumber(m.league.round),
    home: m.teams.home.name,
    away: m.teams.away.name,
    venue: m.fixture.venue && m.fixture.venue.name ? m.fixture.venue.name + (m.fixture.venue.city ? ', ' + m.fixture.venue.city : '') : '',
    kickoff: m.fixture.timestamp * 1000,
    status,
    statusNote: ['AWD', 'WO'].includes(s) ? 'Awarded by the competition: admin must decide the outcome' : s === 'SUSP' || s === 'INT' ? m.fixture.status.long : '',
    live: status === 'live' ? { home: m.goals.home, away: m.goals.away, minute: m.fixture.status.elapsed } : null,
    result90
  };
}

export async function fetchFixtures({ key, from, to, season, leagues }) {
  const out = [];
  for (const id of Object.keys(leagues)) {
    const rows = await get(`/fixtures?league=${id}&season=${season}&from=${from}&to=${to}&timezone=UTC`, key);
    rows.forEach(m => out.push(normalise(m, leagues)));
  }
  return out;
}

export async function fetchLive({ key, leagues }) {
  const rows = await get('/fixtures?live=' + Object.keys(leagues).join('-'), key);
  return rows.map(m => normalise(m, leagues));
}
