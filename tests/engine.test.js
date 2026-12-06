// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const E = require('../js/engine.js');
const C = require('../js/config.js');

const fx = (id, h, a, status = 'final', confirmed = true) => ({ id, status, kickoff: 1000, result: h == null ? null : { home: h, away: a, confirmedAt: confirmed ? 1 : null } });
const tk = (id, userId, picks, createdAt = 0) => ({ id, userId, picks, createdAt });

test('outcome uses the 90-minute score', () => {
  assert.equal(E.outcomeOf({ home: 2, away: 1 }), 'H');
  assert.equal(E.outcomeOf({ home: 1, away: 1 }), 'D');
  assert.equal(E.outcomeOf({ home: 0, away: 3 }), 'A');
});

test('default: no fee from the pot, prize is the full pot', () => {
  const b = E.potBreakdown(5000, 40, C.rules.platformFeeBps);
  assert.deepEqual([b.pot, b.platformFee, b.prize], [200000, 0, 200000]);
});

test('optional pot fee still works and stays integer', () => {
  const b = E.potBreakdown(5000, 40, 1000);
  assert.deepEqual([b.pot, b.platformFee, b.prize], [200000, 20000, 180000]);
  assert.throws(() => E.potBreakdown(5000.5, 2, 1000));
});

test('tie splits equally and reports the remainder', () => {
  assert.deepEqual(E.splitPrize(9000, 3), { share: 3000, remainder: 0 });
  assert.deepEqual(E.splitPrize(1000, 3), { share: 333, remainder: 1 });
});

test('settlement: highest score wins, ties share, void excluded', () => {
  const F = [fx('a', 1, 0), fx('b', 0, 0), fx('c', 0, 2), { id: 'd', status: 'postponed', kickoff: 1000, result: null }];
  const T = [tk('t1', 'u1', { a: 'H', b: 'D', c: 'H', d: 'H' }), tk('t2', 'u2', { a: 'H', b: 'D', c: 'D', d: 'A' }), tk('t3', 'u3', { a: 'A', b: 'A', c: 'A', d: 'D' })];
  const s = E.settlePool({ entryFee: 2000 }, T, F, C.rules);
  assert.equal(s.type, 'payout');
  assert.equal(s.countingFixtures, 3);
  assert.equal(s.topScore, 2);
  assert.deepEqual(s.winners.map(w => w.userId).sort(), ['u1', 'u2']);
  assert.equal(s.breakdown.prize, 6000);
  assert.equal(s.share, 3000);
  assert.equal(s.remainder, 0);
  assert.deepEqual(s.ranks.map(r => r.rank), [1, 1, 3]);
});

test('settlement refuses unconfirmed results', () => {
  assert.throws(() => E.settlePool({ entryFee: 1000 }, [], [fx('a', 1, 0, 'final', false)], C.rules), /confirmed/);
});

test('all-void pool refunds every entry', () => {
  const F = [{ id: 'a', status: 'cancelled', kickoff: 1, result: null }];
  const s = E.settlePool({ entryFee: 1000 }, [tk('t1', 'u1', {}), tk('t2', 'u2', {})], F, C.rules);
  assert.equal(s.type, 'refund');
  assert.equal(s.refunds.reduce((a, r) => a + r.amount, 0), 2000);
});

test('pool status follows the lock time', () => {
  const F = [{ id: 'a', status: 'scheduled', kickoff: 10 * 3600e3, result: null }];
  const p = { lockAt: E.lockTime(F, 5) };
  assert.equal(E.poolStatus(p, F, 0, C.rules), 'open');
  assert.equal(E.poolStatus(p, F, 8 * 3600e3, C.rules), 'closing');
  assert.equal(E.poolStatus(p, F, 10 * 3600e3 - 60e3, C.rules), 'closed');
  assert.equal(E.canEnter(E.poolStatus(p, F, 10 * 3600e3, C.rules)), false);
});

test('picks must cover every non-void fixture with H/D/A', () => {
  const F = [fx('a', null), { id: 'b', status: 'postponed' }];
  assert.deepEqual(E.validatePicks({}, F), ['a']);
  assert.deepEqual(E.validatePicks({ a: 'D' }, F), []);
  assert.throws(() => E.validatePicks({ a: 'X' }, F));
  assert.throws(() => E.validatePicks({ a: 'H', z: 'H' }, F));
});

test('withdrawal fee is 10% of the amount withdrawn, rounded up to whole UGX', () => {
  assert.deepEqual(E.withdrawalBreakdown(50000, C.rules.withdrawalFeeBps), { amount: 50000, fee: 5000, net: 45000, feeBps: 1000 });
  assert.equal(E.withdrawalBreakdown(1005, 1000).fee, 101);
});

test('pools need at least 20 matches by default', () => {
  assert.equal(C.rules.minFixturesPerPool, 20);
});

test('home results: only finished games from each league\'s current match week', () => {
  const now = 100000, f = (id, league, matchday, kickoff, status = 'final', gwId = 'w1') => ({ id, league, matchday, kickoff, status, gwId, result: status === 'final' ? { home: 1, away: 0 } : null });
  const list = [
    f('pl14a', 'Premier League', 14, 1000), f('pl14b', 'Premier League', 14, 2000),
    f('pl15a', 'Premier League', 15, 90000), f('pl15b', 'Premier League', 15, 91000), f('pl15c', 'Premier League', 15, 99000, 'live'),
    f('pl15d', 'Premier League', 15, 200000, 'scheduled'),
    f('pl9', 'Premier League', 9, 95000),               // catch-up game from an old round
    f('pl20', 'Premier League', 20, 96000), f('pl20b', 'Premier League', 20, 300000, 'scheduled'), // brought forward
    f('sa13', 'Serie A', 13, 50000), f('sa13b', 'Serie A', 13, 60000), f('sa14', 'Serie A', 14, 150000, 'scheduled'),
    f('cl1', 'UEFA Champions League', null, 40000, 'final', 'w0'), f('cl2', 'UEFA Champions League', null, 80000, 'final', 'w1'),
    f('pd16', 'La Liga', 16, 98000, 'postponed')
  ];
  assert.deepEqual(E.currentWeekResults(list, now).map(x => x.id), ['pl15b', 'pl15a', 'cl2', 'sa13b', 'sa13']);
});

test('results are grouped by league, big five first', () => {
  const f = (id, league) => ({ id, league });
  const g = E.groupByLeague([f(1, 'UEFA Champions League'), f(2, 'Serie A'), f(3, 'Premier League'), f(4, ''), f(5, 'Serie A'), f(6, 'Eredivisie')]);
  assert.deepEqual(g.map(x => [x.league, x.fixtures.map(y => y.id)]), [['Premier League', [3]], ['Serie A', [2, 5]], ['Eredivisie', [6]], ['UEFA Champions League', [1]], ['', [4]]]);
});
