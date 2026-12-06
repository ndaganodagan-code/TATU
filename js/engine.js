/*
 * TATU: rules engine.
 * Pure functions with no browser dependencies. In the demo they run in the
 * page; in production this same module runs on the server (Node), which is
 * the only place allowed to score tickets and calculate payouts.
 * All money values are integer UGX.
 */
(function (root) {
  const PICKS = ['H', 'D', 'A'];
  const PICK_LABEL = { H: 'Home win', D: 'Draw', A: 'Away win' };
  const VOID_STATUSES = ['postponed', 'abandoned', 'cancelled'];

  function assertInt(n, name) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(name + ' must be a non-negative whole number of UGX');
  }

  function isVoid(f) { return VOID_STATUSES.includes(f.status); }

  /* Outcome after 90 minutes plus stoppage time. Extra time and penalties are
     never part of `result.home/away` unless pool rules say otherwise. */
  function outcomeOf(result) {
    if (!result || result.home == null || result.away == null) return null;
    return result.home > result.away ? 'H' : result.home < result.away ? 'A' : 'D';
  }

  function potBreakdown(entryFee, entries, feeBps) {
    assertInt(entryFee, 'Entry fee'); assertInt(entries, 'Entries'); assertInt(feeBps, 'Fee');
    const pot = entryFee * entries;
    const platformFee = Math.floor((pot * feeBps) / 10000);
    return { entryFee, entries, pot, platformFee, prize: pot - platformFee, feeBps };
  }

  /* Equal split between tied winners. The indivisible remainder is reported,
     never hidden; config.rules.remainderPolicy decides where it goes. */
  function splitPrize(prize, winners) {
    assertInt(prize, 'Prize');
    if (!winners) return { share: 0, remainder: prize };
    const share = Math.floor(prize / winners);
    return { share, remainder: prize - share * winners };
  }

  /* Score one ticket. `provisional` also counts live or unconfirmed results,
     for the live leaderboard only. Settlement always uses confirmed results. */
  function scoreTicket(picks, fixtures, opts) {
    const provisional = opts && opts.provisional;
    let correct = 0, counted = 0, voided = 0, pending = 0;
    const details = fixtures.map(f => {
      const pick = picks[f.id] || null;
      if (isVoid(f)) { voided++; return { fixtureId: f.id, pick, state: 'void', outcome: null }; }
      const r = f.result;
      const usable = r && (r.confirmedAt || (provisional && r.home != null));
      if (!usable) { pending++; return { fixtureId: f.id, pick, state: 'pending', outcome: null }; }
      const outcome = outcomeOf(r);
      counted++;
      const ok = pick === outcome;
      if (ok) correct++;
      return { fixtureId: f.id, pick, outcome, state: ok ? 'correct' : 'wrong', provisional: !r.confirmedAt };
    });
    return { correct, counted, voided, pending, details };
  }

  /* Standard competition ranking: 1, 1, 3 ... Ties share a rank. */
  function rankTickets(tickets, fixtures, opts) {
    const rows = tickets.map(t => ({ ticket: t, ...scoreTicket(t.picks, fixtures, opts) }));
    rows.sort((a, b) => b.correct - a.correct || a.ticket.createdAt - b.ticket.createdAt);
    let rank = 0, prev = null;
    rows.forEach((r, i) => { if (r.correct !== prev) { rank = i + 1; prev = r.correct; } r.rank = rank; });
    return rows;
  }

  function lockTime(fixtures, leadMinutes) {
    const live = fixtures.filter(f => !isVoid(f));
    const first = Math.min(...(live.length ? live : fixtures).map(f => f.kickoff));
    return first - leadMinutes * 60000;
  }

  /* Display status of a pool at time `now`. */
  function poolStatus(pool, fixtures, now, rules) {
    if (pool.suspended) return 'suspended';
    if (pool.settlement && !pool.settlement.reversedAt) return pool.settlement.type === 'refund' ? 'refunded' : 'settled';
    if (now < pool.lockAt) return pool.lockAt - now <= rules.closingSoonMinutes * 60000 ? 'closing' : 'open';
    const resolved = fixtures.every(f => isVoid(f) || (f.status === 'final' && f.result && f.result.confirmedAt));
    if (resolved) return 'review';
    const started = fixtures.some(f => f.status === 'live' || f.status === 'final' || f.kickoff <= now);
    return started ? 'live' : 'closed';
  }

  function canEnter(status) { return status === 'open' || status === 'closing'; }

  /* Validate a full set of picks for a pool. Void fixtures may be left blank. */
  function validatePicks(picks, fixtures) {
    const missing = [];
    for (const f of fixtures) {
      const p = picks[f.id];
      if (p == null) { if (!isVoid(f)) missing.push(f.id); continue; }
      if (!PICKS.includes(p)) throw new Error('Invalid prediction for a fixture');
    }
    const known = new Set(fixtures.map(f => f.id));
    for (const k of Object.keys(picks)) if (!known.has(k)) throw new Error('Prediction for a fixture that is not in this pool');
    return missing;
  }

  /* Settle a pool. Returns a settlement record; the caller writes it to the
     ledger. Throws when any included fixture is still unresolved. */
  function settlePool(pool, tickets, fixtures, rules) {
    const unresolved = fixtures.filter(f => !isVoid(f) && !(f.status === 'final' && f.result && f.result.confirmedAt));
    if (unresolved.length) throw new Error(unresolved.length + ' fixture(s) still need a confirmed result or a void status');
    const counting = fixtures.filter(f => !isVoid(f));
    const bd = potBreakdown(pool.entryFee, tickets.length, rules.platformFeeBps);
    if (!counting.length && rules.refundIfAllVoid) {
      return { type: 'refund', breakdown: bd, refunds: tickets.map(t => ({ userId: t.userId, ticketId: t.id, amount: pool.entryFee })), ranks: [], winners: [], share: 0, remainder: 0, countingFixtures: 0 };
    }
    const ranks = rankTickets(tickets, fixtures);
    const top = ranks.length ? ranks[0].correct : 0;
    const winners = ranks.filter(r => r.correct === top);
    const { share, remainder } = splitPrize(bd.prize, winners.length);
    return {
      type: 'payout',
      breakdown: bd,
      topScore: top,
      countingFixtures: counting.length,
      voidFixtures: fixtures.length - counting.length,
      winners: winners.map(w => ({ userId: w.ticket.userId, ticketId: w.ticket.id, correct: w.correct, amount: share })),
      share,
      remainder,
      ranks: ranks.map(r => ({ ticketId: r.ticket.id, userId: r.ticket.userId, correct: r.correct, rank: r.rank }))
    };
  }

  /* Withdrawal fee: deducted from the amount withdrawn, never from balances or prizes. */
  function withdrawalBreakdown(amount, feeBps) {
    assertInt(amount, 'Amount'); assertInt(feeBps, 'Fee');
    const fee = Math.ceil((amount * feeBps) / 10000);
    return { amount, fee, net: amount - fee, feeBps };
  }


  /* Results for the current match week only: for each league, the finished games of its
     current round (Premier League matchweek, La Liga jornada...). The current round is the
     latest round in which at least two games have kicked off, so one game brought forward
     from a later round doesn't move the week on, and catch-up games from older rounds are
     left out. Fixtures without a round number (knockout ties, older feeds) fall back to the
     TATU game week of that league's latest game. Newest first. */
  function currentWeekResults(fixtures, now) {
    const byLeague = new Map();
    for (const f of fixtures) { const k = f.league || ''; if (!byLeague.has(k)) byLeague.set(k, []); byLeague.get(k).push(f); }
    const out = [];
    for (const list of byLeague.values()) {
      const started = list.filter(f => f.kickoff <= now && !isVoid(f));
      if (!started.length) continue;
      const rounds = new Map();
      for (const f of started) if (f.matchday) rounds.set(f.matchday, (rounds.get(f.matchday) || 0) + 1);
      let keep;
      if (rounds.size) {
        const total = md => list.filter(f => f.matchday === md && !isVoid(f)).length;
        const nums = [...rounds.keys()].sort((a, b) => b - a);
        const cur = nums.find(md => rounds.get(md) >= Math.min(2, total(md))) || nums[0];
        keep = f => f.matchday === cur;
      } else {
        const latest = started.reduce((a, f) => (f.kickoff > a.kickoff ? f : a));
        keep = f => f.gwId === latest.gwId;
      }
      for (const f of list) if (keep(f) && f.status === 'final' && f.result) out.push(f);
    }
    return out.sort((a, b) => b.kickoff - a.kickoff);
  }

  /* Groups fixtures by league for display: the big five first (Premier League, La Liga,
     Serie A, Bundesliga, Ligue 1), then the rest A to Z. Order inside a group is kept. */
  const LEAGUE_ORDER = ['Premier League', 'La Liga', 'Serie A', 'Bundesliga', 'Ligue 1'];
  function groupByLeague(fixtures) {
    const groups = new Map();
    for (const f of fixtures) { const k = f.league || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
    const rank = k => { const i = LEAGUE_ORDER.indexOf(k); return i < 0 ? (k ? LEAGUE_ORDER.length : LEAGUE_ORDER.length + 1) : i; };
    return [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0])).map(([league, list]) => ({ league, fixtures: list }));
  }

  const ENGINE = { currentWeekResults, groupByLeague, withdrawalBreakdown, PICKS, PICK_LABEL, VOID_STATUSES, isVoid, outcomeOf, potBreakdown, splitPrize, scoreTicket, rankTickets, lockTime, poolStatus, canEnter, validatePicks, settlePool };
  if (typeof module !== 'undefined' && module.exports) module.exports = ENGINE;
  else root.WPEngine = ENGINE;
})(typeof window !== 'undefined' ? window : globalThis);
