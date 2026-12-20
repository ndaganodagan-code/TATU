/*
 * TATU: demo data store and API.
 *
 * In this demo the "server" is simulated in the browser so the whole product
 * can be clicked through without accounts or hosting. Every function on
 * WP.api mirrors an endpoint of the production server described in
 * docs/ARCHITECTURE.md and db/schema.sql: it validates input, checks
 * permissions, writes a double-entry ledger row for every money movement,
 * and appends to the audit log. Balances are never stored; they are the sum
 * of ledger rows for an account.
 */
(function () {
  const C = window.WP_CONFIG, E = window.WPEngine;
  const KEY = 'tatu-demo-v2';
  const H = 3600e3, DAY = 24 * H, MIN = 60e3;
  const WP = (window.WP = window.WP || {});

  /* ---------- persistence: localStorage, then sessionStorage, then window.name ---------- */
  const backends = [
    () => window.localStorage,
    () => window.sessionStorage
  ];
  let store = null;
  for (const b of backends) {
    try { const s = b(); s.setItem('__wp', '1'); s.removeItem('__wp'); store = s; break; } catch (e) { /* unavailable */ }
  }
  function readRaw() {
    try { if (store) return store.getItem(KEY); } catch (e) {}
    try { const w = JSON.parse(window.name || '{}'); return w[KEY] || null; } catch (e) { return null; }
  }
  function writeRaw(s) {
    try { if (store) { store.setItem(KEY, s); return; } } catch (e) {}
    try { window.name = JSON.stringify({ [KEY]: s }); } catch (e) {}
  }

  /* ---------- helpers ---------- */
  let db;
  const now = () => Date.now() + (db ? (db.live ? db.serverOffset || 0 : db.clockOffset) : 0);
  const uid = p => p + '_' + Math.random().toString(36).slice(2, 8) + (db ? (db.seq++).toString(36) : '');
  // Public pools at some entry levels use only their first N matches (config: publicPoolMatchCaps).
  // The admin chooses these matches; the demo's sample pools use the earliest kick-offs.
  const matchCap = fee => +((C.publicPoolMatchCaps || {})[fee]) || 0;
  const capFixtures = (fx, fee) => { const n = matchCap(fee); const s = [...fx].sort((a, b) => a.kickoff - b.kickoff); return n > 0 ? s.slice(0, n) : s; };
  function fail(msg) { const e = new Error(msg); e.userFacing = true; throw e; }
  // Live mode (site connected to the TATU server): the page keeps a copy of the server's data
  // under its own key, so sample data never mixes with real accounts, pools or groups.
  const SKEY = 'tatu-live-v1', MODE = 'tatu-mode';
  const liveFlag = () => { try { return !!store && store.getItem(MODE) === 'live'; } catch (e) { return false; } };
  function save() {
    if (db && db.live) { try { if (store) store.setItem(SKEY, JSON.stringify(db)); } catch (e) {} return; }
    writeRaw(JSON.stringify(db));
  }
  function emptyDb() { return { version: 2, live: true, createdAt: Date.now(), clockOffset: 0, seq: 1, session: { userId: null }, users: [], groups: [], gameWeeks: [], fixtures: [], pools: [], tickets: [], ledger: [], notifications: [], audit: [], reports: [] }; }
  function mulberry32(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  function code(rnd) { let s = ''; for (let i = 0; i < 6; i++) s += CODE_CHARS[Math.floor((rnd || Math.random)() * CODE_CHARS.length)]; return s; }
  function initials(name) { return String(name).trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '?'; }
  function normContact(c) {
    c = String(c || '').trim();
    if (c.includes('@')) {
      if (!/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(c)) fail('Enter a valid email address.');
      return c.toLowerCase();
    }
    let p = c.replace(/[\s()-]/g, '');
    if (/^0[37]\d{8}$/.test(p)) p = '+256' + p.slice(1);
    if (/^256[37]\d{8}$/.test(p)) p = '+' + p;
    if (!/^\+256[37]\d{8}$/.test(p)) fail('Enter a Ugandan phone number like 0772 123 456, or an email address.');
    return p;
  }
  function cleanText(s, max, label, min) {
    s = String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim();
    if (min && s.length < min) fail(label + ' needs at least ' + min + ' characters.');
    if (s.length > max) fail(label + ' can be at most ' + max + ' characters.');
    return s;
  }

  /* ---------- ledger (double entry) ---------- */
  function post(txnType, lines, meta) {
    const sum = lines.reduce((a, l) => a + l.amount, 0);
    if (sum !== 0) throw new Error('Ledger transaction does not balance');
    const txn = uid('txn'), at = now();
    for (const l of lines) {
      if (!Number.isSafeInteger(l.amount)) throw new Error('Ledger amounts must be whole UGX');
      db.ledger.push({ id: uid('led'), txn, at, type: txnType, account: l.account, amount: l.amount, poolId: meta.poolId || null, ticketId: meta.ticketId || null, memo: meta.memo || '' });
    }
    return txn;
  }
  function balance(account) { return db.ledger.reduce((a, l) => (l.account === account ? a + l.amount : a), 0); }
  const acct = { user: id => 'user:' + id, pool: id => 'pool:' + id, platform: 'platform', demoBank: 'demo-issuer' };

  function audit(actorId, action, target, details) {
    db.audit.push({ id: uid('aud'), at: now(), actorId: actorId || 'system', action, target, details: details || {} });
  }
  function notify(userId, title, body, link) {
    db.notifications.push({ id: uid('ntf'), userId, at: now(), title, body, link: link || '', read: false });
  }

  /* ---------- lookups ---------- */
  const q = {
    user: id => db.users.find(u => u.id === id),
    group: id => db.groups.find(g => g.id === id),
    gw: id => db.gameWeeks.find(g => g.id === id),
    fixture: id => db.fixtures.find(f => f.id === id),
    pool: id => db.pools.find(p => p.id === id),
    ticket: id => db.tickets.find(t => t.id === id),
    poolFixtures: p => p.fixtureIds.map(id => db.fixtures.find(f => f.id === id)).filter(Boolean).sort((a, b) => a.kickoff - b.kickoff),
    poolTickets: p => db.tickets.filter(t => t.poolId === p.id && !t.refundedAt),
    status: p => E.poolStatus(p, q.poolFixtures(p), now(), C.rules),
    gwFixtures: gwId => db.fixtures.filter(f => f.gwId === gwId).sort((a, b) => a.kickoff - b.kickoff),
    me: () => (db.session.userId ? q.user(db.session.userId) : null),
    isMember: (g, userId) => g.members.some(m => m.userId === userId && m.status === 'member'),
    canSeePool(p, user) {
      if (p.type === 'public') return p.published !== false || (user && user.role === 'admin');
      if (!user) return false;
      if (user.role === 'admin') return true;
      const g = q.group(p.groupId);
      return !!g && !g.suspended && q.isMember(g, user.id);
    },
    myTicket: (p, userId) => db.tickets.find(t => t.poolId === p.id && t.userId === userId && !t.refundedAt),
    // Standings with points. On the live site they come from the server (other players' picks never reach the browser).
    standings(p) {
      const fx = q.poolFixtures(p);
      if (p.board) {
        const counted = fx.filter(f => !E.isVoid(f) && f.result && (f.result.confirmedAt || (!p.settlement && f.result.home != null))).length;
        return p.board.map(b => ({ ticket: { id: b.ticketId, userId: b.userId, createdAt: b.createdAt, poolId: p.id }, correct: b.points, counted, rank: b.rank }));
      }
      return E.rankTickets(q.poolTickets(p), fx, { provisional: !p.settlement });
    },
    // How the pool picked, as totals per match.
    pickCounts(p) {
      if (p.pickCounts) return p.pickCounts;
      const out = {}; q.poolTickets(p).forEach(t => Object.entries(t.picks || {}).forEach(([f, k]) => { (out[f] = out[f] || { H: 0, D: 0, A: 0 })[k]++; })); return out;
    }
  };

  function requireUser() { const u = q.me(); if (!u) fail('Please sign in first.'); if (u.status === 'suspended') fail('This account is suspended. Contact support.'); return u; }
  function requireAdmin() { const u = requireUser(); if (u.role !== 'admin') fail('Admin access only.'); return u; }

  /* ---------- settlement writer (server side in production) ---------- */
  function writeSettlement(pool, actorId) {
    const fixtures = q.poolFixtures(pool), tickets = q.poolTickets(pool);
    const s = E.settlePool(pool, tickets, fixtures, C.rules);
    const pa = acct.pool(pool.id), meta = { poolId: pool.id };
    if (s.type === 'refund') {
      for (const r of s.refunds) post('refund', [{ account: pa, amount: -r.amount }, { account: acct.user(r.userId), amount: r.amount }], { ...meta, ticketId: r.ticketId, memo: 'All fixtures void: entry credited back (simulated)' });
    } else if (tickets.length) {
      const lines = [{ account: pa, amount: -s.breakdown.pot }, { account: acct.platform, amount: s.breakdown.platformFee + (C.rules.remainderPolicy === 'platform' ? s.remainder : 0) }];
      for (const w of s.winners) lines.push({ account: acct.user(w.userId), amount: w.amount });
      if (C.rules.remainderPolicy !== 'platform' && s.remainder) lines[1].amount += s.remainder;
      post('settlement', lines, { ...meta, memo: 'Pool settled: ' + s.winners.length + ' winner(s), simulated payout' });
    }
    pool.settlement = { ...s, at: now(), by: actorId };
    for (const t of tickets) {
      const w = s.type === 'payout' && s.winners.find(x => x.ticketId === t.id);
      const r = s.ranks.find(x => x.ticketId === t.id);
      notify(t.userId, s.type === 'refund' ? 'Pool void: entry credited back' : w ? 'You won ' + WP.fmt.ugx(w.amount) + ' (simulated)' : 'Results are in',
        s.type === 'refund' ? pool.name + ': every fixture was void, so your simulated entry was credited back.' : pool.name + ': you scored ' + (r ? r.correct : 0) + '/' + s.countingFixtures + '.' + (w && s.winners.length > 1 ? ' Prize split ' + s.winners.length + ' ways.' : ''),
        'results.html#' + pool.id);
    }
    audit(actorId, 'pool.settle', pool.id, { type: s.type, entries: tickets.length, pot: s.breakdown.pot, fee: s.breakdown.platformFee, prize: s.breakdown.prize, winners: s.winners.length, share: s.share, remainder: s.remainder });
    return pool.settlement;
  }

  function reverseSettlement(pool, actorId, reason) {
    const s = pool.settlement; if (!s) return;
    const rows = db.ledger.filter(l => l.poolId === pool.id && (l.type === 'settlement' || l.type === 'refund'));
    const byAcct = {};
    rows.forEach(r => { byAcct[r.account] = (byAcct[r.account] || 0) - r.amount; });
    const lines = Object.entries(byAcct).filter(([, a]) => a).map(([account, amount]) => ({ account, amount }));
    if (lines.length) post('reversal', lines, { poolId: pool.id, memo: 'Settlement reversed for correction: ' + reason });
    pool.settlementHistory = pool.settlementHistory || [];
    pool.settlementHistory.push({ ...s, reversedAt: now(), reversedBy: actorId, reason });
    pool.settlement = null;
    audit(actorId, 'pool.settlement.reverse', pool.id, { reason });
  }

  /* ---------- seed: clearly labelled sample data ---------- */
  function seed() {
    const t0 = Date.now();
    const rnd = mulberry32(1512);
    db = { version: 2, createdAt: t0, clockOffset: 0, seq: 1, session: { userId: null }, users: [], groups: [], gameWeeks: [], fixtures: [], pools: [], tickets: [], ledger: [], notifications: [], audit: [], reports: [] };
    const base = Math.floor(t0 / H) * H;
    const eatDay = Math.floor((t0 + 3 * H) / DAY) * DAY - 3 * H; // midnight EAT today
    const at = (d, h) => eatDay + d * DAY + h * H;

    // Sample clubs: fictional names, not real teams.
    // Sample clubs: fictional names in two fictional divisions, not real teams.
    const towns = ['Kampala', 'Jinja', 'Gulu', 'Mbarara', 'Entebbe', 'Masaka', 'Lira', 'Fort Portal', 'Arua', 'Soroti', 'Hoima', 'Kabale', 'Tororo', 'Mbale', 'Mukono', 'Wakiso', 'Kasese', 'Busia', 'Iganga', 'Moroto', 'Kitgum', 'Masindi', 'Mityana', 'Bushenyi'];
    const nick = ['Lions', 'Rapids', 'Stars', 'Bulls', 'Mariners', 'Rhinos', 'Eagles', 'Kobs', 'Thunder', 'Comets', 'Rangers', 'Highlanders', 'Rocks', 'Hawks', 'Warriors', 'Wanderers', 'Peaks', 'Borderers', 'Falcons', 'Leopards', 'Kites', 'Royals', 'Hornets', 'Buffaloes'];
    const divA = towns.map((t, i) => [t + ' ' + nick[i], t, 'Sample League A']);
    const divB = towns.map((t, i) => [t + (i % 2 ? ' United' : ' City'), t, 'Sample League B']);

    const firsts = ['Aisha', 'Brian', 'Catherine', 'Daniel', 'Esther', 'Francis', 'Grace', 'Henry', 'Irene', 'Joseph', 'Kevin', 'Lillian', 'Moses', 'Naome', 'Oscar', 'Patience', 'Ronald', 'Sarah', 'Timothy', 'Vivian', 'Winnie', 'Yusuf', 'Zainab', 'Allan'];
    const lasts = ['N.', 'K.', 'O.', 'M.', 'A.', 'B.', 'S.', 'T.'];
    const created = t0 - 40 * DAY;
    function mkUser(name, contact, role, extra) {
      const u = { id: uid('usr'), name, handle: name.toLowerCase().replace(/[^a-z]+/g, '') + Math.floor(rnd() * 90 + 10), contact, role: role || 'user', status: 'active', sample: true, createdAt: created, ageConfirmed: true, prefs: { notifyResults: true, notifyClosing: true, weeklyLimit: 0, breakUntil: 0 }, ...extra };
      db.users.push(u);
      db.ledger.push({ id: uid('led'), txn: uid('txn'), at: created, type: 'demo_credit', account: acct.user(u.id), amount: C.demo.startingBalance, memo: 'Starting demo balance (simulated)' }, { id: uid('led'), txn: 'seed', at: created, type: 'demo_credit', account: acct.demoBank, amount: -C.demo.startingBalance, memo: 'Demo issuer' });
      return u;
    }
    const demo = mkUser('Demo Player', '+256700000001', 'user', { handle: 'demoplayer' });
    const admin = mkUser('Sample Admin', 'admin@tatu.example', 'admin', { handle: 'sampleadmin' });
    const players = [];
    for (let i = 0; i < 48; i++) players.push(mkUser(firsts[i % firsts.length] + ' ' + lasts[(i * 5 + Math.floor(i / 8)) % lasts.length], '+2567' + String(10000000 + i * 7919).slice(0, 8), 'user'));

    function mkGW(n, start, end) { const g = { id: 'gw' + n, number: n, name: 'Game Week ' + n, startsAt: start, endsAt: end, published: true, createdAt: created, sample: true }; db.gameWeeks.push(g); return g; }
    function pairs() { const out = []; for (const d of [divA, divB]) { const a = d.slice().sort(() => rnd() - 0.5); for (let i = 0; i < a.length; i += 2) out.push([a[i], a[i + 1]]); } return out.sort(() => rnd() - 0.5); }
    function mkFix(gw, home, away, kickoff, status, result, extra) {
      const f = { id: uid('fx'), gwId: gw.id, league: home[2], home: home[0], away: away[0], venue: home[1] + ' Sample Ground', kickoff, status, published: true, suspended: false, result: null, source: 'Sample data (manual)', sample: true, ...extra };
      if (result) f.result = { home: result[0], away: result[1], source: 'Manual entry: sample data', enteredBy: admin.id, enteredAt: kickoff + 2 * H, confirmedBy: result[2] === false ? null : admin.id, confirmedAt: result[2] === false ? null : kickoff + 3 * H };
      db.fixtures.push(f); return f;
    }
    const score = () => { const r = rnd(); return r < 0.42 ? [Math.floor(rnd() * 3) + 1, Math.floor(rnd() * 2)] : r < 0.68 ? [Math.floor(rnd() * 3), Math.floor(rnd() * 3)].map((x, i, a) => a[0]) : [Math.floor(rnd() * 2), Math.floor(rnd() * 3) + 1]; };

    // Game week -1 (settled), current (in progress), next (open).
    const gwPrev = mkGW(48, at(-10, 0), at(-6, 0));
    const gwCur = mkGW(49, at(-2, 0), at(1, 0));
    const gwNext = mkGW(50, at(3, 0), at(6, 0));
    const P = pairs(), Q = pairs(), R = pairs();
    const HRS = [13, 15, 16, 17, 18, 19, 20, 21];
    const prevF = P.map((p, i) => mkFix(gwPrev, p[0], p[1], at(-9 + Math.floor(i / 8), HRS[i % 8]), 'final', [...score()]));
    const curF = Q.map((p, i) => {
      if (i < 16) return mkFix(gwCur, p[0], p[1], at(-2 + Math.floor(i / 8), HRS[i % 8]), 'final', i === 15 ? [2, 2, false] : [...score()]);
      if (i === 16) return mkFix(gwCur, p[0], p[1], base - H, 'live', null, { live: { home: 1, away: 0, minute: 58 } });
      if (i === 17) return mkFix(gwCur, p[0], p[1], at(-1, 14), 'postponed', null, { statusNote: 'Waterlogged pitch (sample)' });
      return mkFix(gwCur, p[0], p[1], base + (i - 15) * H, 'scheduled');
    });
    curF[16].result = { home: 1, away: 0, source: 'Live score: sample data', enteredBy: admin.id, enteredAt: base, confirmedBy: null, confirmedAt: null, live: true };
    const nextF = R.map((p, i) => mkFix(gwNext, p[0], p[1], at(3 + Math.floor(i / 8), HRS[i % 8]), 'scheduled'));
    nextF[3].venue = ''; // venue not available, shown as such

    // Pools
    function mkPool(o) {
      const fx = o.fixtures;
      const p = { id: o.id || uid('pool'), type: o.type || 'public', groupId: o.groupId || null, gwId: o.gw.id, name: o.name, entryFee: o.fee, fixtureIds: fx.map(f => f.id), subsetLabel: o.subsetLabel || '', lockAt: E.lockTime(fx, C.rules.lockLeadMinutes), rules: { ...C.rules }, suspended: false, settlement: null, createdBy: o.by || admin.id, createdAt: o.gw.startsAt - 5 * DAY, published: true, sample: true };
      db.pools.push(p); return p;
    }
    function shuffle(a) { return a.slice().sort(() => rnd() - 0.5); }
    function randPicks(fx) { const o = {}; fx.forEach(f => { if (!E.isVoid(f)) o[f.id] = E.PICKS[Math.floor(rnd() * 3)]; }); return o; }
    function enter(pool, user, picks, when) {
      const t = { id: uid('tkt'), poolId: pool.id, userId: user.id, picks, createdAt: when, updatedAt: when, revisions: [], sample: true };
      db.tickets.push(t);
      db.ledger.push({ id: uid('led'), txn: 'seed-' + t.id, at: when, type: 'entry', account: acct.user(user.id), amount: -pool.entryFee, poolId: pool.id, ticketId: t.id, memo: 'Entry: ' + pool.name + ' (simulated)' }, { id: uid('led'), txn: 'seed-' + t.id, at: when, type: 'entry', account: acct.pool(pool.id), amount: pool.entryFee, poolId: pool.id, ticketId: t.id, memo: 'Entry held in pool' });
      return t;
    }
    function forceScore(picks, fx, target) {
      const counted = fx.filter(f => !E.isVoid(f) && f.result);
      let correct = counted.filter(f => picks[f.id] === E.outcomeOf(f.result)).length;
      for (const f of counted) {
        const o = E.outcomeOf(f.result);
        if (correct > target && picks[f.id] === o) { picks[f.id] = E.PICKS.find(x => x !== o); correct--; }
        else if (correct < target && picks[f.id] !== o) { picks[f.id] = o; correct++; }
      }
      return picks;
    }
    const levels = C.publicEntryLevels;
    const counts = { prev: [42, 30, 15, 10, 6, 4], cur: [36, 25, 14, 8, 5, 3], next: [18, 12, 7, 4, 2, 1] };
    function publicSet(gw, fx, cnt, key) {
      return levels.map((fee, i) => {
        const pfx = capFixtures(fx, fee);
        const pool = mkPool({ id: 'pool-' + gw.number + '-' + fee, gw, fixtures: pfx, fee, name: gw.name + ' · UGX ' + fee.toLocaleString('en-UG') });
        shuffle(players).slice(0, cnt[i]).forEach((u, k) => enter(pool, u, key === 'prev' ? forceScore(randPicks(pfx), pfx, Math.min(pfx.length, 8 + Math.floor(rnd() * 6))) : randPicks(pfx), pool.lockAt - (k + 2) * 3 * H));
        return pool;
      });
    }
    const prevPools = publicSet(gwPrev, prevF, counts.prev, 'prev');
    // Tie for first in the UGX 5,000 pool: Demo Player and two sample players on 6/8.
    const tiePool = prevPools[2];
    const tieT = q.poolTickets(tiePool);
    forceScore(tieT[0].picks, prevF, 15); forceScore(tieT[1].picks, prevF, 15);
    enter(tiePool, demo, forceScore(randPicks(prevF), prevF, 15), tiePool.lockAt - 30 * H);
    const prevOneK = prevPools[0];
    enter(prevOneK, demo, forceScore(randPicks(prevF), prevF, 11), prevOneK.lockAt - 28 * H);

    const curPools = publicSet(gwCur, curF, counts.cur, 'cur');
    enter(curPools[1], demo, randPicks(curF), curPools[1].lockAt - 20 * H);
    const nextPools = publicSet(gwNext, nextF, counts.next, 'next');

    // Private groups
    const crew = shuffle(players).slice(0, 7);
    const g1 = { id: 'grp-ntinda', name: 'Ntinda Office Pool', description: 'Friday banter, weekend picks. Sample group for the demo.', initials: 'NO', color: '#78D9BD', image: '', ownerId: demo.id, inviteCode: 'NTD4K7', approvalRequired: true, suspended: false, createdAt: created + DAY, sample: true, log: [],
      members: [{ userId: demo.id, role: 'owner', status: 'member', joinedAt: created + DAY }, ...crew.slice(0, 6).map((u, i) => ({ userId: u.id, role: 'member', status: 'member', joinedAt: created + (i + 2) * DAY })), { userId: crew[6].id, role: 'member', status: 'pending', joinedAt: t0 - 5 * H }] };
    const g2Owner = players[30];
    const g2 = { id: 'grp-gulu', name: 'Gulu Weekend Crew', description: 'Sample private group you are not a member of. Its pools stay hidden from non-members.', initials: 'GW', color: '#C6A0FF', image: '', ownerId: g2Owner.id, inviteCode: 'GLU8M2', approvalRequired: false, suspended: false, createdAt: created + 3 * DAY, sample: true, log: [],
      members: [{ userId: g2Owner.id, role: 'owner', status: 'member', joinedAt: created + 3 * DAY }, ...players.slice(31, 36).map(u => ({ userId: u.id, role: 'member', status: 'member', joinedAt: created + 4 * DAY }))] };
    db.groups.push(g1, g2);
    const gp1 = mkPool({ id: 'pool-ntinda-' + gwPrev.number, type: 'private', groupId: g1.id, gw: gwPrev, fixtures: prevF, fee: 3000, name: 'Ntinda · ' + gwPrev.name, by: demo.id });
    g1.members.filter(m => m.status === 'member').forEach((m, i) => enter(gp1, q.user(m.userId), forceScore(randPicks(prevF), prevF, m.userId === demo.id ? 13 : i === 2 ? 16 : 8 + Math.floor(rnd() * 5)), gp1.lockAt - (i + 1) * 2 * H));
    const gp2 = mkPool({ id: 'pool-ntinda-' + gwNext.number, type: 'private', groupId: g1.id, gw: gwNext, fixtures: nextF.slice(0, 20), fee: 3000, name: 'Ntinda · ' + gwNext.name, subsetLabel: 'Subset: 20 of 24 fixtures chosen by the group owner', by: demo.id });
    crew.slice(0, 4).forEach((u, i) => enter(gp2, u, randPicks(nextF.slice(0, 20)), t0 - (i + 1) * 4 * H));
    const gp3 = mkPool({ id: 'pool-gulu-' + gwNext.number, type: 'private', groupId: g2.id, gw: gwNext, fixtures: nextF, fee: 10000, name: 'Gulu Crew · ' + gwNext.name, by: g2Owner.id });
    players.slice(30, 34).forEach((u, i) => enter(gp3, u, randPicks(nextF), t0 - (i + 1) * 3 * H));
    g1.log.push({ at: created + DAY, by: demo.id, action: 'Group created' }, { at: gp2.createdAt, by: demo.id, action: 'Pool created: ' + gp2.name + ', UGX 3,000 entry, 20 fixtures' });
    g2.log.push({ at: created + 3 * DAY, by: g2Owner.id, action: 'Group created' });

    // Settle previous game week (sample) through the same settlement writer.
    [...prevPools, gp1].forEach(p => writeSettlement(p, admin.id));
    db.notifications = db.notifications.filter(n => n.userId === demo.id);
    db.notifications.forEach(n => { n.at = gwPrev.endsAt + 4 * H; n.read = true; });
    notify(demo.id, 'Results in: ' + gwPrev.name, 'You shared first place in the UGX 5,000 pool. Your simulated winnings are in your balance.', 'results.html#' + tiePool.id);
    notify(demo.id, crew[6].name + ' asked to join Ntinda Office Pool', 'Approve or decline on the group page.', 'group.html#' + g1.id);
    notify(demo.id, gwNext.name + ' pools are open', 'Six public entry levels from UGX 1,000. Make your picks before the first kick-off.', 'pools.html');
    db.reports.push({ id: uid('rpt'), at: t0 - 6 * H, reporterId: players[3].id, targetType: 'group', targetId: g2.id, reason: 'Group description links to an outside betting site (sample report).', status: 'open' });

    db.audit = db.audit.map(a => ({ ...a, at: gwPrev.endsAt + 3 * H }));
    audit(admin.id, 'gameweek.create', gwNext.id, { name: gwNext.name, sample: true });
    audit(admin.id, 'pool.create', 'pool-' + gwNext.number + '-*', { levels, fixtures: nextF.length });
    audit(admin.id, 'result.enter', curF[15].id, { score: '2-2', source: 'Manual entry: sample data', awaiting: 'confirmation' });
    audit(admin.id, 'fixture.status', curF[17].id, { status: 'postponed', note: 'Waterlogged pitch (sample)' });
    db.audit.forEach((a, i) => { if (i >= db.audit.length - 4) a.at = t0 - (4 - (i - db.audit.length + 4)) * 2 * H; });
    db.session.userId = null;
    save();
  }

  /* ---------- API (mirrors server endpoints) ---------- */
  const api = {
    /* auth */
    normPhone(p) { return normContact(p); },
    /* Demo-only accounts (no server): phone number and password, kept in this browser. */
    signUp({ name, phone, passwordHash, dateOfBirth, district, ageOk }) {
      name = cleanText(name, 60, 'Name', 2);
      const contact = normContact(phone);
      if (contact.includes('@')) fail('Enter a Ugandan phone number like 0772 123 456.');
      if (!passwordHash) fail('Choose a password.');
      if (!ageOk) fail('You must be ' + C.rules.minAge + ' or older to open an account.');
      if (db.users.some(u => u.contact === contact)) fail('An account with this phone number already exists. Log in instead.');
      const u = { id: uid('usr'), name, handle: name.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 16) || 'player', contact, pwHash: passwordHash, dateOfBirth, district: district || '', role: 'user', status: 'active', sample: false, createdAt: now(), ageConfirmed: true, prefs: { notifyResults: true, notifyClosing: true, weeklyLimit: 0, breakUntil: 0 } };
      db.users.push(u);
      post('demo_credit', [{ account: acct.demoBank, amount: -C.demo.startingBalance }, { account: acct.user(u.id), amount: C.demo.startingBalance }], { memo: 'Starting demo balance (simulated)' });
      db.session.userId = u.id;
      notify(u.id, 'Welcome to ' + C.brand.name, 'Your demo wallet has ' + WP.fmt.ugx(C.demo.startingBalance) + ' in simulated funds. Nothing here is real money.', 'pools.html');
      audit(u.id, 'user.signup', u.id, { contact: 'phone' });
      save(); return u;
    },
    signIn({ phone, passwordHash }) {
      let contact; try { contact = normContact(phone); } catch (e) { fail('Enter the phone number you signed up with.'); }
      const u = db.users.find(x => x.contact === contact);
      if (!u || !u.pwHash || u.pwHash !== passwordHash) fail('Phone number or password is wrong.');
      if (u.status === 'suspended') fail('This account is suspended.');
      db.session.userId = u.id; audit(u.id, 'user.signin', u.id); save(); return u;
    },
    /* Mirrors an account from the Supabase-backed server (js/backend.js) into this page's state. */
    adoptAccount(p) {
      if (!p || !p.id) fail('Account not found');
      let u = q.user(p.id);
      const role = p.role === 'admin' ? 'admin' : 'user';
      if (!u) {
        u = { id: p.id, name: p.full_name, handle: p.handle, contact: p.phone, role, status: p.status, sample: false, server: true, createdAt: Date.parse(p.created_at) || now(), ageConfirmed: true, district: p.district || '', prefs: { notifyResults: p.notify_results !== false, notifyClosing: p.notify_closing !== false, weeklyLimit: p.weekly_limit || 0, breakUntil: Date.parse(p.break_until) || 0 } };
        db.users.push(u);
        post('demo_credit', [{ account: acct.demoBank, amount: -C.demo.startingBalance }, { account: acct.user(u.id), amount: C.demo.startingBalance }], { memo: 'Starting demo balance (simulated)' });
        notify(u.id, 'Welcome to ' + C.brand.name, 'Your account is ready. Your wallet has ' + WP.fmt.ugx(C.demo.startingBalance) + ' in simulated funds. Nothing here is real money.', 'pools.html');
      } else Object.assign(u, { name: p.full_name, handle: p.handle, contact: p.phone, role, status: p.status, server: true, district: p.district || '' });
      db.session.userId = u.id; save(); return u;
    },
    signInAs(userId) { const u = q.user(userId); if (!u) fail('Unknown account'); db.session.userId = u.id; save(); return u; },
    signOut() { db.session.userId = null; save(); },
    updateProfile(patch) {
      const u = requireUser();
      if ('name' in patch) u.name = cleanText(patch.name, 60, 'Name', 2);
      if ('handle' in patch) { const h = cleanText(patch.handle, 20, 'Username', 3).toLowerCase(); if (!/^[a-z0-9_]+$/.test(h)) fail('Username can use letters, numbers and underscores.'); u.handle = h; }
      if ('contact' in patch) { const c = normContact(patch.contact); if (db.users.some(x => x.contact === c && x.id !== u.id)) fail('That phone or email is used by another account.'); u.contact = c; }
      if ('prefs' in patch) {
        const p = patch.prefs;
        const lim = parseInt(p.weeklyLimit, 10) || 0; if (lim < 0 || lim > 10000000) fail('Weekly limit is out of range.');
        u.prefs = { notifyResults: !!p.notifyResults, notifyClosing: !!p.notifyClosing, weeklyLimit: lim, breakUntil: u.prefs.breakUntil };
      }
      audit(u.id, 'user.update', u.id, { fields: Object.keys(patch) }); save(); return u;
    },
    takeBreak(days) { const u = requireUser(); u.prefs.breakUntil = now() + days * DAY; audit(u.id, 'user.break', u.id, { days }); save(); },

    /* wallet (simulated) */
    balance: userId => balance(acct.user(userId)),
    demoTopUp() {
      const u = requireUser(); const b = balance(acct.user(u.id));
      const amt = Math.min(C.demo.topUpAmount, C.demo.maxBalance - b);
      if (amt <= 0) fail('Demo balance is already at the ' + WP.fmt.ugx(C.demo.maxBalance) + ' cap.');
      post('demo_credit', [{ account: acct.demoBank, amount: -amt }, { account: acct.user(u.id), amount: amt }], { memo: 'Demo credit added (simulated, not withdrawable)' });
      audit(u.id, 'wallet.demo_credit', u.id, { amount: amt }); save(); return amt;
    },
    resetBalance() {
      const u = requireUser(); const diff = C.demo.startingBalance - balance(acct.user(u.id));
      if (!diff) fail('Balance is already at the starting amount.');
      post('demo_reset', [{ account: acct.demoBank, amount: -diff }, { account: acct.user(u.id), amount: diff }], { memo: 'Demo balance reset to ' + WP.fmt.ugx(C.demo.startingBalance) });
      audit(u.id, 'wallet.demo_reset', u.id, { adjustment: diff }); save(); return diff;
    },
    deposit() { fail('Real deposits are unavailable. This demo has no licensed payment provider.'); },
    withdraw() { fail('Withdrawals are unavailable. Simulated balances are not real money and cannot be withdrawn or transferred.'); },

    /* entering a pool */
    enterPool(poolId, picks) {
      const u = requireUser(); const p = q.pool(poolId);
      if (!p || !q.canSeePool(p, u)) fail('Pool not found.');
      const st = q.status(p);
      if (!E.canEnter(st)) fail('This pool is ' + WP.fmt.statusLabel(st).toLowerCase() + '. Entries are closed.');
      if (db.tickets.filter(t => t.poolId === p.id && t.userId === u.id && !t.refundedAt).length >= p.rules.maxTicketsPerPool) fail('You already have a ticket in this pool. You can edit it until the pool locks.');
      if (u.prefs.breakUntil > now()) fail('You are taking a break until ' + WP.fmt.when(u.prefs.breakUntil) + '.');
      const fx = q.poolFixtures(p);
      const missing = E.validatePicks(picks, fx); if (missing.length) fail('Pick an outcome for every fixture (' + missing.length + ' left).');
      if (u.prefs.weeklyLimit) {
        const spent = -db.ledger.filter(l => l.account === acct.user(u.id) && l.type === 'entry' && l.at > now() - 7 * DAY).reduce((a, l) => a + l.amount, 0);
        if (spent + p.entryFee > u.prefs.weeklyLimit) fail('This entry would pass your weekly limit of ' + WP.fmt.ugx(u.prefs.weeklyLimit) + '.');
      }
      if (balance(acct.user(u.id)) < p.entryFee) fail('Not enough simulated balance. Add demo credit in your wallet.');
      const t = { id: uid('tkt'), poolId: p.id, userId: u.id, picks: { ...picks }, createdAt: now(), updatedAt: now(), revisions: [] };
      t.txn = post('entry', [{ account: acct.user(u.id), amount: -p.entryFee }, { account: acct.pool(p.id), amount: p.entryFee }], { poolId: p.id, ticketId: t.id, memo: 'Entry: ' + p.name + ' (simulated)' });
      db.tickets.push(t);
      notify(u.id, 'Ticket confirmed', p.name + ': ' + fx.length + ' predictions recorded. ' + WP.fmt.ugx(p.entryFee) + ' simulated entry.', 'tickets.html#' + t.id);
      audit(u.id, 'ticket.create', t.id, { pool: p.id, fee: p.entryFee });
      save(); return t;
    },
    updateTicket(ticketId, picks) {
      const u = requireUser(); const t = q.ticket(ticketId);
      if (!t || t.userId !== u.id) fail('Ticket not found.');
      const p = q.pool(t.poolId);
      if (!E.canEnter(q.status(p))) fail('This pool has locked. Tickets cannot be changed after the lock time.');
      const missing = E.validatePicks(picks, q.poolFixtures(p)); if (missing.length) fail('Pick an outcome for every fixture.');
      t.revisions.push({ at: now(), picks: t.picks }); t.picks = { ...picks }; t.updatedAt = now();
      audit(u.id, 'ticket.update', t.id, { pool: p.id, revision: t.revisions.length });
      save(); return t;
    },

    /* groups */
    createGroup({ name, description, initials: ini, color, image, approvalRequired }) {
      const u = requireUser();
      name = cleanText(name, 40, 'Group name', 3); description = cleanText(description, 160, 'Description');
      ini = cleanText(ini || initials(name), 3, 'Initials', 1).toUpperCase();
      if (!/^#[0-9a-fA-F]{6}$/.test(color || '')) color = '#78D9BD';
      if (image && !/^data:image\/(png|jpeg|webp);base64,/.test(image)) fail('Image must be PNG, JPEG or WebP.');
      if (image && image.length > 250000) fail('Image is too large. Use one under about 180 KB.');
      let c; do c = code(); while (db.groups.some(g => g.inviteCode === c));
      const g = { id: uid('grp'), name, description, initials: ini, color, image: image || '', ownerId: u.id, inviteCode: c, approvalRequired: !!approvalRequired, suspended: false, createdAt: now(), members: [{ userId: u.id, role: 'owner', status: 'member', joinedAt: now() }], log: [{ at: now(), by: u.id, action: 'Group created' }] };
      db.groups.push(g); audit(u.id, 'group.create', g.id, { name }); save(); return g;
    },
    updateGroup(groupId, patch) {
      const u = requireUser(); const g = q.group(groupId); if (!g || g.ownerId !== u.id) fail('Only the group owner can change settings.');
      const changes = [];
      if ('name' in patch) { const v = cleanText(patch.name, 40, 'Group name', 3); if (v !== g.name) { changes.push('name'); g.name = v; } }
      if ('description' in patch) { const v = cleanText(patch.description, 160, 'Description'); if (v !== g.description) { changes.push('description'); g.description = v; } }
      if ('initials' in patch) { const v = cleanText(patch.initials, 3, 'Initials', 1).toUpperCase(); if (v !== g.initials) { changes.push('initials'); g.initials = v; } }
      if ('approvalRequired' in patch && !!patch.approvalRequired !== g.approvalRequired) { g.approvalRequired = !!patch.approvalRequired; changes.push('approval ' + (g.approvalRequired ? 'on' : 'off')); }
      if (changes.length) { g.log.push({ at: now(), by: u.id, action: 'Settings changed: ' + changes.join(', ') }); audit(u.id, 'group.update', g.id, { changes }); }
      save(); return g;
    },
    regenerateInvite(groupId) {
      const u = requireUser(); const g = q.group(groupId); if (!g || g.ownerId !== u.id) fail('Only the owner can do this.');
      let c; do c = code(); while (db.groups.some(x => x.inviteCode === c));
      g.inviteCode = c; g.log.push({ at: now(), by: u.id, action: 'Invite code replaced; old links stop working' }); audit(u.id, 'group.invite.regenerate', g.id); save(); return c;
    },
    findGroupByCode(c) { c = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return db.groups.find(g => g.inviteCode === c && !g.suspended) || null; },
    joinGroup(c) {
      const u = requireUser(); const g = api.findGroupByCode(c); if (!g) fail('That invite code is not valid. Ask the group owner for a new one.');
      const m = g.members.find(x => x.userId === u.id);
      if (m) { if (m.status === 'member') return g; if (m.status === 'pending') fail('Your request is waiting for the owner to approve.'); if (m.status === 'removed') fail('The owner removed you from this group.'); }
      const status = g.approvalRequired ? 'pending' : 'member';
      g.members.push({ userId: u.id, role: 'member', status, joinedAt: now() });
      g.log.push({ at: now(), by: u.id, action: status === 'member' ? 'Joined with invite code' : 'Requested to join' });
      notify(g.ownerId, status === 'member' ? u.name + ' joined ' + g.name : u.name + ' asked to join ' + g.name, status === 'member' ? 'They used your invite code.' : 'Approve or decline on the group page.', 'group.html#' + g.id);
      audit(u.id, 'group.join', g.id, { status }); save(); return g;
    },
    setMember(groupId, userId, action) {
      const u = requireUser(); const g = q.group(groupId); if (!g || g.ownerId !== u.id) fail('Only the owner can manage members.');
      const m = g.members.find(x => x.userId === userId); if (!m || m.role === 'owner') fail('Member not found.');
      const name = (q.user(userId) || {}).name;
      if (action === 'approve') { m.status = 'member'; notify(userId, 'You joined ' + g.name, 'The owner approved your request.', 'group.html#' + g.id); }
      else if (action === 'decline' || action === 'remove') m.status = 'removed';
      g.log.push({ at: now(), by: u.id, action: 'Member ' + action + 'd: ' + name });
      audit(u.id, 'group.member.' + action, g.id, { userId }); save();
    },
    reportGroup(groupId, reason) {
      const u = requireUser(); const g = q.group(groupId); if (!g) fail('Group not found.');
      reason = cleanText(reason, 300, 'Reason', 5);
      db.reports.push({ id: uid('rpt'), at: now(), reporterId: u.id, targetType: 'group', targetId: g.id, reason, status: 'open' });
      audit(u.id, 'report.create', g.id, {}); save();
    },
    createPrivatePool(groupId, { name, gwId, fixtureIds, entryFee }) {
      const u = requireUser(); const g = q.group(groupId);
      if (!g || g.ownerId !== u.id) fail('Only the group owner can create pools.');
      if (g.suspended) fail('This group is suspended.');
      name = cleanText(name, 50, 'Pool name', 3);
      const fee = Number(entryFee);
      const F = C.privatePoolFee;
      if (!Number.isSafeInteger(fee) || fee < F.min || fee > F.max || fee % F.step) fail('Entry fee must be a whole amount from ' + WP.fmt.ugx(F.min) + ' to ' + WP.fmt.ugx(F.max) + ', in steps of ' + WP.fmt.ugx(F.step) + '.');
      const gw = q.gw(gwId); if (!gw) fail('Choose a game week.');
      const fx = [...new Set(fixtureIds)].map(q.fixture);
      if (!fx.length || fx.some(f => !f || f.gwId !== gw.id || !f.published || f.suspended || f.status !== 'scheduled')) fail('Choose at least one scheduled fixture from this game week.');
      const MINP = C.rules.minFixturesPrivatePool || C.rules.minFixturesPerPool;
      if (fx.length < MINP) fail('A private pool needs at least ' + MINP + ' matches. You chose ' + fx.length + '.');
      const lockAt = E.lockTime(fx, C.rules.lockLeadMinutes);
      if (lockAt <= now()) fail('The first fixture you chose kicks off too soon. Pick later fixtures.');
      const all = q.gwFixtures(gw.id).filter(f => f.published && !f.suspended && f.status === 'scheduled').length;
      const p = { id: uid('pool'), type: 'private', groupId: g.id, gwId: gw.id, name, entryFee: fee, fixtureIds: fx.map(f => f.id), subsetLabel: fx.length < all ? 'Subset: ' + fx.length + ' of ' + all + ' fixtures chosen by the group owner' : '', lockAt, rules: { ...C.rules }, suspended: false, settlement: null, createdBy: u.id, createdAt: now(), published: true };
      db.pools.push(p);
      g.log.push({ at: now(), by: u.id, action: 'Pool created: ' + name + ', ' + WP.fmt.ugx(fee) + ' entry, ' + fx.length + ' fixtures, locks ' + WP.fmt.when(lockAt) });
      g.members.filter(m => m.status === 'member' && m.userId !== u.id).forEach(m => notify(m.userId, 'New pool in ' + g.name, name + ' · ' + WP.fmt.ugx(fee) + ' entry.', 'pool.html#' + p.id));
      audit(u.id, 'pool.create.private', p.id, { group: g.id, fee, fixtures: fx.length, rules: p.rules });
      save(); return p;
    },

    /* notifications */
    markRead(id) { const u = requireUser(); db.notifications.forEach(n => { if (n.userId === u.id && (!id || n.id === id)) n.read = true; }); save(); },

    /* ---------- admin ---------- */
    admin: {
      createGameWeek({ number, name, startsAt, endsAt }) {
        const a = requireAdmin(); number = parseInt(number, 10);
        if (!(number > 0)) fail('Game week number is required.');
        if (db.gameWeeks.some(g => g.number === number)) fail('That game week number already exists.');
        if (!(startsAt < endsAt)) fail('End must be after start.');
        const g = { id: 'gw' + number, number, name: cleanText(name || 'Game Week ' + number, 40, 'Name', 3), startsAt, endsAt, published: true, createdAt: now() };
        db.gameWeeks.push(g); audit(a.id, 'gameweek.create', g.id, { name: g.name }); save(); return g;
      },
      updateGameWeek(id, { name, startsAt, endsAt }) {
        const a = requireAdmin(); const g = q.gw(id); if (!g) fail('Not found');
        if (!(startsAt < endsAt)) fail('End must be after start.');
        const before = { name: g.name, startsAt: g.startsAt, endsAt: g.endsAt };
        g.name = cleanText(name, 40, 'Name', 3); g.startsAt = startsAt; g.endsAt = endsAt;
        audit(a.id, 'gameweek.update', g.id, { before, after: { name: g.name, startsAt, endsAt } }); save();
      },
      saveFixture(f0) {
        const a = requireAdmin();
        const home = cleanText(f0.home, 40, 'Home team', 2), away = cleanText(f0.away, 40, 'Away team', 2), venue = cleanText(f0.venue, 60, 'Venue');
        if (home.toLowerCase() === away.toLowerCase()) fail('Home and away teams must differ.');
        if (!q.gw(f0.gwId)) fail('Choose a game week.');
        if (!Number.isFinite(f0.kickoff)) fail('Kick-off time is required.');
        if (f0.id) {
          const f = q.fixture(f0.id); if (!f) fail('Not found');
          const inPools = db.pools.filter(p => p.fixtureIds.includes(f.id));
          if (inPools.some(p => q.status(p) !== 'open' && q.status(p) !== 'closing') && (f.home !== home || f.away !== away || f.kickoff !== f0.kickoff)) fail('Teams and kick-off cannot change once a pool containing this fixture has locked. Use a status change instead.');
          const before = { home: f.home, away: f.away, venue: f.venue, kickoff: f.kickoff };
          Object.assign(f, { home, away, venue, kickoff: f0.kickoff });
          inPools.forEach(p => { if (E.canEnter(q.status(p))) p.lockAt = E.lockTime(q.poolFixtures(p), p.rules.lockLeadMinutes); });
          audit(a.id, 'fixture.update', f.id, { before, after: { home, away, venue, kickoff: f0.kickoff } }); save(); return f;
        }
        const f = { id: uid('fx'), gwId: f0.gwId, home, away, venue, kickoff: f0.kickoff, status: 'scheduled', published: false, suspended: false, result: null, source: 'Manual entry by admin' };
        db.fixtures.push(f); audit(a.id, 'fixture.create', f.id, { home, away, kickoff: f.kickoff, source: f.source }); save(); return f;
      },
      setFixtureFlag(id, flag, value) {
        const a = requireAdmin(); const f = q.fixture(id); if (!f) fail('Not found');
        if (!['published', 'suspended'].includes(flag)) fail('Bad flag');
        f[flag] = !!value; audit(a.id, 'fixture.' + (flag === 'published' ? (value ? 'publish' : 'unpublish') : (value ? 'suspend' : 'unsuspend')), f.id, {}); save();
      },
      setFixtureStatus(id, status, note) {
        const a = requireAdmin(); const f = q.fixture(id); if (!f) fail('Not found');
        if (!['scheduled', 'live', 'postponed', 'abandoned', 'cancelled'].includes(status)) fail('Use Enter result to mark a fixture final.');
        const pools = db.pools.filter(p => p.fixtureIds.includes(f.id));
        if (pools.some(p => p.settlement)) fail('A settled pool includes this fixture. Use the correction process.');
        const before = f.status; f.status = status; f.statusNote = cleanText(note, 120, 'Note');
        if (E.VOID_STATUSES.includes(status)) { f.result = null; }
        pools.forEach(p => q.poolTickets(p).forEach(t => notify(t.userId, f.home + ' v ' + f.away + ' is ' + status, E.VOID_STATUSES.includes(status) ? 'Excluded from scoring in ' + p.name + ' under the published rules. Your ticket is unchanged.' : 'Status updated.', 'leaderboard.html#' + p.id)));
        audit(a.id, 'fixture.status', f.id, { before, after: status, note: f.statusNote, rule: E.VOID_STATUSES.includes(status) ? 'exclude from scoring' : '' }); save();
      },
      enterResult(id, { home, away, source }) {
        const a = requireAdmin(); const f = q.fixture(id); if (!f) fail('Not found');
        home = Number(home); away = Number(away);
        if (![home, away].every(n => Number.isInteger(n) && n >= 0 && n < 50)) fail('Scores must be whole numbers.');
        source = cleanText(source, 80, 'Source', 3);
        if (db.pools.some(p => p.settlement && p.fixtureIds.includes(f.id))) fail('A settled pool includes this fixture. Use Correct result.');
        if (f.kickoff > now()) fail('This fixture has not kicked off yet.');
        const before = f.result ? f.result.home + '-' + f.result.away : null;
        f.status = 'final'; f.live = null;
        f.result = { home, away, source, enteredBy: a.id, enteredAt: now(), confirmedBy: null, confirmedAt: null };
        audit(a.id, 'result.enter', f.id, { before, after: home + '-' + away, source, basis: '90 minutes + stoppage time' }); save();
      },
      confirmResult(id) {
        const a = requireAdmin(); const f = q.fixture(id); if (!f || !f.result || f.status !== 'final') fail('No result to confirm.');
        f.result.confirmedBy = a.id; f.result.confirmedAt = now();
        audit(a.id, 'result.confirm', f.id, { score: f.result.home + '-' + f.result.away, enteredBy: f.result.enteredBy, source: f.result.source }); save();
      },
      correctResult(id, { home, away, source, reason }) {
        const a = requireAdmin(); const f = q.fixture(id); if (!f || !f.result) fail('Not found');
        reason = cleanText(reason, 200, 'Reason', 10);
        db.pools.filter(p => p.settlement && p.fixtureIds.includes(f.id)).forEach(p => reverseSettlement(p, a.id, reason));
        const before = f.result.home + '-' + f.result.away;
        f.result = null; f.status = 'live';
        api.admin.enterResult(id, { home, away, source });
        audit(a.id, 'result.correct', f.id, { before, after: home + '-' + away, reason });
        save();
      },
      createPublicPools({ gwId, fixtureIds, levels, subsetLabel }) {
        const a = requireAdmin(); const gw = q.gw(gwId); if (!gw) fail('Choose a game week.');
        const fx = [...new Set(fixtureIds)].map(q.fixture);
        if (!fx.length || fx.some(f => !f || f.gwId !== gw.id || !f.published || f.suspended || f.status !== 'scheduled')) fail('Choose published, scheduled fixtures from this game week.');
        levels = levels.map(Number).filter(l => C.publicEntryLevels.includes(l));
        if (!levels.length) fail('Choose at least one entry level.');
        // Levels with a match limit (UGX 20,000 and 50,000) take at most that many of the
        // admin's chosen matches; the other levels need the usual minimum.
        levels.forEach(l => { if (matchCap(l) && fx.length > matchCap(l)) fail('UGX ' + l.toLocaleString('en-UG') + ' pools take at most ' + matchCap(l) + ' matches. You chose ' + fx.length + '.'); });
        if (levels.some(l => !matchCap(l)) && fx.length < C.rules.minFixturesPerPool) fail('A pool needs at least ' + C.rules.minFixturesPerPool + ' matches. You chose ' + fx.length + '.');
        const lockAt = E.lockTime(fx, C.rules.lockLeadMinutes); if (lockAt <= now()) fail('The first fixture kicks off too soon.');
        const all = q.gwFixtures(gw.id).filter(f => f.published && !f.suspended && f.status === 'scheduled').length;
        const sub = fx.length < all ? cleanText(subsetLabel || ('Subset: ' + fx.length + ' of ' + all + ' fixtures'), 80, 'Subset label', 3) : '';
        const made = levels.map(fee => {
          const label = matchCap(fee) && !subsetLabel ? '' : sub;
          const p = { id: uid('pool'), type: 'public', groupId: null, gwId: gw.id, name: gw.name + (label ? ' · Special' : '') + ' · UGX ' + fee.toLocaleString('en-UG'), entryFee: fee, fixtureIds: fx.map(f => f.id), subsetLabel: label, lockAt, rules: { ...C.rules }, suspended: false, settlement: null, createdBy: a.id, createdAt: now(), published: true };
          db.pools.push(p); return p;
        });
        audit(a.id, 'pool.create', made.map(p => p.id).join(','), { levels, fixtures: fx.length, subsetLabel: sub, rules: C.rules }); save(); return made;
      },
      suspendPool(id, on, reason) {
        const a = requireAdmin(); const p = q.pool(id); if (!p) fail('Not found'); if (p.settlement) fail('Settled pools are read-only.');
        p.suspended = !!on; p.suspendReason = on ? cleanText(reason, 200, 'Reason', 3) : '';
        q.poolTickets(p).forEach(t => notify(t.userId, p.name + (on ? ' suspended' : ' restored'), on ? 'Reason: ' + p.suspendReason : 'The pool is active again.', 'pool.html#' + p.id));
        audit(a.id, on ? 'pool.suspend' : 'pool.unsuspend', p.id, { reason: p.suspendReason }); save();
      },
      refundPool(id, reason) {
        const a = requireAdmin(); const p = q.pool(id); if (!p || !p.suspended) fail('Suspend the pool before refunding it.'); if (p.settlement) fail('Settled pools are read-only.');
        reason = cleanText(reason, 200, 'Reason', 5);
        q.poolTickets(p).forEach(t => {
          post('refund', [{ account: acct.pool(p.id), amount: -p.entryFee }, { account: acct.user(t.userId), amount: p.entryFee }], { poolId: p.id, ticketId: t.id, memo: 'Pool cancelled: entry credited back (simulated)' });
          t.refundedAt = now(); notify(t.userId, 'Entry credited back', p.name + ' was cancelled. ' + WP.fmt.ugx(p.entryFee) + ' simulated credit returned.', 'wallet.html');
        });
        p.settlement = { type: 'refund', at: now(), by: a.id, reason, breakdown: E.potBreakdown(p.entryFee, 0, C.rules.platformFeeBps), winners: [], ranks: [], refunds: [] };
        audit(a.id, 'pool.refund', p.id, { reason }); save();
      },
      settle(id) {
        const a = requireAdmin(); const p = q.pool(id); if (!p) fail('Not found');
        if (p.settlement) fail('Already settled.');
        if (p.suspended) fail('Pool is suspended.');
        const st = q.status(p); if (st !== 'review') fail('Every fixture needs a confirmed result or a void status first.');
        const s = writeSettlement(p, a.id); save(); return s;
      },
      setUserStatus(userId, status) {
        const a = requireAdmin(); const u = q.user(userId); if (!u) fail('Not found'); if (u.id === a.id) fail('You cannot suspend yourself.');
        u.status = status === 'suspended' ? 'suspended' : 'active'; audit(a.id, 'user.' + (u.status === 'suspended' ? 'suspend' : 'restore'), u.id, {}); save();
      },
      resolveReport(id, action) {
        const a = requireAdmin(); const r = db.reports.find(x => x.id === id); if (!r) fail('Not found');
        if (action === 'suspend') { const g = q.group(r.targetId); if (g) { g.suspended = true; db.pools.filter(p => p.groupId === g.id && !p.settlement).forEach(p => { p.suspended = true; p.suspendReason = 'Group suspended after review'; }); } }
        r.status = action === 'suspend' ? 'actioned' : 'dismissed'; r.resolvedBy = a.id; r.resolvedAt = now();
        audit(a.id, 'report.' + r.status, r.targetId, { report: r.id }); save();
      },
      setGroupSuspended(id, on) { const a = requireAdmin(); const g = q.group(id); if (!g) fail('Not found'); g.suspended = !!on; audit(a.id, on ? 'group.suspend' : 'group.restore', g.id, {}); save(); },
      shiftClock(ms) { const a = requireAdmin(); db.clockOffset = ms === 0 ? 0 : db.clockOffset + ms; audit(a.id, 'demo.clock', 'clock', { offsetHours: Math.round(db.clockOffset / H) }); save(); }
    },

    /* Football data feed (data/fixtures.json, written by server/sync.mjs). Upserts
       provider fixtures; results arrive UNCONFIRMED and never overwrite a confirmed
       or settled result. Never invents data: only what the feed contains. */
    mergeFeed(feed) {
      if (db.live) return false; // live mode: fixtures come from the server state
      if (!feed || !feed.provider || !Array.isArray(feed.fixtures) || !feed.fixtures.length || !Array.isArray(feed.gameWeeks)) return false;
      if (db.feed && db.feed.generatedAt >= feed.generatedAt) return false;
      const num = s => parseInt(String(s).replace(/\D/g, '').slice(2), 10) || 0;
      for (const w of feed.gameWeeks) {
        const id = 'pv-' + w.id; let g = q.gw(id);
        if (!g) { g = { id, number: num(w.id), name: String(w.name).slice(0, 40), startsAt: +w.startsAt, endsAt: +w.endsAt, published: true, createdAt: now(), provider: feed.provider }; db.gameWeeks.push(g); audit('provider', 'gameweek.import', id, { provider: feed.provider }); }
      }
      const ok = v => typeof v === 'string' ? v.slice(0, 80) : '';
      const md = v => Number.isInteger(v) && v > 0 ? v : null;
      const ST = ['scheduled', 'live', 'final', 'postponed', 'abandoned', 'cancelled'];
      let added = 0, updated = 0;
      for (const x of feed.fixtures) {
        if (!x || !x.providerRef || !Number.isFinite(+x.kickoff) || !ST.includes(x.status)) continue;
        let f = db.fixtures.find(y => y.providerRef === x.providerRef);
        const pools = f ? db.pools.filter(p => p.fixtureIds.includes(f.id)) : [];
        const lockedOrSettled = pools.some(p => p.settlement || !E.canEnter(q.status(p)));
        if (!f) {
          f = { id: uid('fx'), providerRef: ok(x.providerRef), gwId: 'pv-' + x.gwId, league: ok(x.league), matchday: md(x.matchday), home: ok(x.home), away: ok(x.away), venue: ok(x.venue), kickoff: +x.kickoff, status: 'scheduled', published: true, suspended: false, result: null, source: feed.provider };
          db.fixtures.push(f); added++;
        } else if (!lockedOrSettled) { f.kickoff = +x.kickoff; f.venue = ok(x.venue); pools.forEach(p => { p.lockAt = E.lockTime(q.poolFixtures(p), p.rules.lockLeadMinutes); }); }
        if (pools.some(p => p.settlement)) { if (x.result90 && f.result && (x.result90.home !== f.result.home || x.result90.away !== f.result.away)) f.providerMismatch = x.result90; continue; }
        if (md(x.matchday)) f.matchday = md(x.matchday);
        const before = f.status;
        f.status = x.status; f.statusNote = ok(x.statusNote);
        f.live = x.live && Number.isInteger(x.live.home) ? { home: x.live.home, away: x.live.away, minute: Number.isInteger(x.live.minute) ? x.live.minute : null } : null;
        if (E.VOID_STATUSES.includes(x.status)) f.result = null;
        else if (x.status === 'final' && x.result90 && Number.isInteger(x.result90.home) && Number.isInteger(x.result90.away)) {
          if (!f.result || !f.result.confirmedAt) { if (!f.result || f.result.home !== x.result90.home || f.result.away !== x.result90.away) f.result = { home: x.result90.home, away: x.result90.away, source: feed.provider + ' feed', enteredBy: 'provider', enteredAt: feed.generatedAt, confirmedBy: null, confirmedAt: null }; }
          else if (f.result.home !== x.result90.home || f.result.away !== x.result90.away) f.providerMismatch = x.result90;
        } else if (x.status === 'final') f.result = f.result && f.result.confirmedAt ? f.result : null; // awarded etc.: admin enters manually
        if (before !== f.status) updated++;
      }
      // Auto-create the public entry-level pools (all but the match-limited levels) for each provider week that has
      // enough upcoming matches (config: footballData.autoCreatePublicPools).
      if (C.footballData.autoCreatePublicPools) for (const w of feed.gameWeeks) {
        const gid = 'pv-' + w.id;
        if (db.pools.some(p => p.gwId === gid && p.type === 'public' && p.createdBy === 'provider')) continue;
        const fx = q.gwFixtures(gid).filter(f => f.published && !f.suspended && f.status === 'scheduled' && f.kickoff - C.rules.lockLeadMinutes * MIN > now());
        if (fx.length < C.rules.minFixturesPerPool) continue;
        const g = q.gw(gid);
        // Levels with a match limit are left for the admin, who chooses their matches.
        C.publicEntryLevels.filter(fee => !matchCap(fee)).forEach(fee => { const pfx = fx; db.pools.push({ id: 'pool-' + gid + '-' + fee, type: 'public', groupId: null, gwId: gid, name: g.name + ' · UGX ' + fee.toLocaleString('en-UG'), entryFee: fee, fixtureIds: pfx.map(f => f.id), subsetLabel: '', lockAt: E.lockTime(pfx, C.rules.lockLeadMinutes), rules: { ...C.rules }, suspended: false, settlement: null, createdBy: 'provider', createdAt: now(), published: true }); });
        audit('provider', 'pool.create.auto', gid, { levels: C.publicEntryLevels.filter(fee => !matchCap(fee)), fixtures: fx.length });
      }
      db.feed = { provider: ok(feed.provider), generatedAt: +feed.generatedAt, note: ok(feed.note), fixtures: feed.fixtures.length };
      if (added) audit('provider', 'fixtures.import', feed.provider, { added, updated });
      save(); return true;
    },

    /* ---------- live mode ---------- */
    isLive: () => !!(db && db.live),
    // Switch this browser to live mode (or back to the in-browser demo).
    setLive(on) {
      try { if (store) { if (on) store.setItem(MODE, 'live'); else { store.removeItem(MODE); store.removeItem(SKEY); } } } catch (e) {}
      if (on && !(db && db.live)) db = emptyDb();
      if (!on && db && db.live) { try { db = JSON.parse(readRaw() || 'null'); } catch (e) { db = null; } if (!db || db.version !== 2 || db.live) seed(); }
      WP.db = db;
    },
    // Rebuilds this page's data from GET /api/state. Server ids are kept, so every
    // action can be sent back to the server unchanged. Fixture ids get an "f" prefix.
    applyState(s) {
      // Rules come from the server's settings, so every page shows what the server enforces.
      const st = s.settings || {}, num = k => (st[k] === undefined || st[k] === null || isNaN(+st[k])) ? undefined : +st[k];
      [['min_fixtures', 'minFixturesPerPool'], ['min_fixtures_private', 'minFixturesPrivatePool'], ['lock_lead_minutes', 'lockLeadMinutes'], ['platform_fee_bps', 'platformFeeBps'], ['auto_results_minutes', 'autoResultsMinutes']]
        .forEach(([k, r]) => { if (num(k) !== undefined) C.rules[r] = num(k); });
      if (num('top_up_amount') !== undefined) C.demo.topUpAmount = num('top_up_amount');
      if (Array.isArray(st.entry_levels) && st.entry_levels.length) C.publicEntryLevels = st.entry_levels.map(Number);
      if (st.public_match_caps && typeof st.public_match_caps === 'object') C.publicPoolMatchCaps = st.public_match_caps;
      const d = emptyDb(), t = v => (v ? Date.parse(v) : 0) || 0, fid = id => 'f' + id;
      const me = s.me || null, anyone = { notifyResults: true, notifyClosing: true, weeklyLimit: 0, breakUntil: 0 };
      d.serverOffset = t(s.server_time) ? t(s.server_time) - Date.now() : 0;
      const users = new Map();
      const person = (id, handle, name) => { if (!users.has(id)) users.set(id, { id, name: name || handle || 'Player', handle: handle || 'player', contact: '', role: 'user', status: 'active', sample: false, createdAt: 0, ageConfirmed: true, prefs: { ...anyone } }); return users.get(id); };
      const hid = h => 'h:' + h;
      if (me) {
        users.set(me.id, { id: me.id, name: me.full_name, handle: me.handle, contact: me.phone, role: me.role === 'admin' ? 'admin' : 'user', status: me.status, sample: false, server: true, createdAt: t(me.created_at), ageConfirmed: true, district: me.district || '', email: me.email || '',
          prefs: { notifyResults: me.notify_results !== false, notifyClosing: me.notify_closing !== false, weeklyLimit: me.weekly_limit || 0, breakUntil: t(me.break_until) } });
        d.session.userId = me.id;
      }
      const uidFor = h => (me && h === me.handle ? me.id : hid(h));
      d.gameWeeks = (s.weeks || []).map(w => ({ id: w.id, number: parseInt(w.id.slice(1), 10) || 0, name: w.name, startsAt: t(w.starts_at), endsAt: t(w.ends_at), published: true, createdAt: 0, provider: 'server' }));
      const providers = new Set();
      d.fixtures = (s.fixtures || []).map(f => {
        if (f.provider && f.provider !== 'manual') providers.add(f.provider);
        const r = f.result;
        return { id: fid(f.id), serverId: f.id, providerRef: f.ref || '', gwId: f.week, league: f.league || '', matchday: Number.isInteger(f.matchday) ? f.matchday : null, home: f.home, away: f.away, venue: f.venue || '', kickoff: t(f.kickoff_at), status: f.status, statusNote: f.note || '', published: true, suspended: false,
          live: f.live && f.live.home != null ? { home: f.live.home, away: f.live.away, minute: f.live.minute } : null,
          result: r ? { home: r.home, away: r.away, source: r.source || f.provider, enteredBy: 'provider', enteredAt: 0, confirmedBy: r.confirmed_at ? 'admin' : null, confirmedAt: t(r.confirmed_at) || null } : null,
          source: f.provider };
      });
      if (providers.size) d.feed = { provider: [...providers][0], generatedAt: Date.now(), note: '', fixtures: d.fixtures.length };
      const fxById = new Map(d.fixtures.map(f => [f.id, f]));
      // Tickets: mine always; everyone's once a pool has locked.
      for (const k of s.tickets || []) {
        const uid = k.mine && me ? me.id : uidFor(k.handle);
        if (!k.mine) person(uid, k.handle);
        const picks = {}; Object.entries(k.picks || {}).forEach(([f, v]) => { picks[fid(f)] = v; });
        d.tickets.push({ id: k.id, poolId: k.pool_id, userId: uid, picks, createdAt: t(k.created_at), updatedAt: t(k.updated_at), revisions: [], correct: k.correct, rank: k.rank, prize: k.prize || 0 });
      }
      for (const p of s.pools || []) {
        const fx = (p.fixture_ids || []).map(fid).filter(id => fxById.has(id));
        const pool = { id: p.id, type: p.kind === 'private' ? 'private' : 'public', groupId: p.group_id || null, gwId: p.week, name: p.name, entryFee: +p.entry_fee, fixtureIds: fx, subsetLabel: '',
          lockAt: E.lockTime(fx.map(id => fxById.get(id)), C.rules.lockLeadMinutes), rules: { ...C.rules }, suspended: !!p.suspended, suspendReason: '', settlement: null, createdBy: p.created_by || 'server', createdAt: t(p.created_at), published: true, server: true };
        const mine = d.tickets.filter(k => k.poolId === p.id);
        // Other players' tickets stay private until the lock; placeholders keep the entry count right.
        for (let i = mine.length; i < +p.entries; i++) d.tickets.push({ id: 'x:' + p.id + ':' + i, poolId: p.id, userId: hid('?'), picks: {}, createdAt: 0, updatedAt: 0, revisions: [], placeholder: true });
        if (Array.isArray(p.board)) {
          pool.board = p.board.map(b => { const userId = b.mine && me ? me.id : uidFor(b.handle); if (!b.mine) person(userId, b.handle); return { ticketId: b.ticket_id, userId, handle: b.handle, points: +b.points || 0, rank: +b.rank || null, prize: +b.prize || 0, createdAt: t(b.created_at) }; });
          if (p.pick_counts) { pool.pickCounts = {}; Object.entries(p.pick_counts).forEach(([f, c]) => { pool.pickCounts[fid(f)] = c; }); }
        }
        const st = p.settlement;
        if (st) {
          const winners = pool.board ? pool.board.filter(b => b.prize > 0).map(b => ({ ticketId: b.ticketId, userId: b.userId, amount: b.prize, correct: b.points }))
            : mine.filter(k => k.prize > 0).map(k => ({ ticketId: k.id, userId: k.userId, amount: k.prize }));
          pool.settlement = { type: st.kind, at: t(st.settled_at), by: 'admin', breakdown: { entries: st.entries, pot: +st.pot_ugx, platformFee: +st.platform_fee_ugx, prize: +st.prize_ugx }, winners, share: +st.share_ugx, remainder: +st.remainder_ugx, topScore: st.top_score, countingFixtures: st.counting_fixtures,
            ranks: pool.board ? pool.board.map(b => ({ ticketId: b.ticketId, userId: b.userId, correct: b.points, rank: b.rank })) : mine.map(k => ({ ticketId: k.id, userId: k.userId, correct: k.correct || 0, rank: k.rank || null })), refunds: [] };
        }
        d.pools.push(pool);
      }
      if (users.has(hid('?')) === false) person(hid('?'), 'player', 'Player');
      for (const g of s.groups || []) {
        const members = (g.members || []).map(m => {
          const id = m.user_id || uidFor(m.handle);
          if (!users.has(id)) person(id, m.handle, m.name);
          return { userId: id, role: m.role, status: m.status, joinedAt: t(m.joined_at) };
        });
        if (me && !members.some(m => m.userId === me.id)) members.push({ userId: me.id, role: g.my_role || 'member', status: g.my_status, joinedAt: 0 });
        const owner = members.find(m => m.role === 'owner');
        const ownerId = owner ? owner.userId : uidFor(g.owner_handle || 'owner');
        if (!users.has(ownerId)) person(ownerId, g.owner_handle);
        d.groups.push({ id: g.id, name: g.name, description: g.description || '', initials: initials(g.name), color: g.color || '#78D9BD', image: '', ownerId, inviteCode: g.invite_code || '', approvalRequired: !!g.approval_required, suspended: !!g.suspended, createdAt: t(g.created_at), members, log: [], server: true });
      }
      if (me && s.wallet) {
        const a = 'user:' + me.id, rows = (s.wallet.entries || []).map(e => ({ id: 'l' + e.id, txn: 't' + e.id, at: t(e.created_at), type: e.kind, account: a, amount: +e.amount, poolId: e.pool_id || null, ticketId: null, memo: e.memo || '' }));
        const missing = +s.wallet.balance - rows.reduce((x, r) => x + r.amount, 0);
        if (missing) rows.push({ id: 'l-earlier', txn: 't-earlier', at: 0, type: 'demo_credit', account: a, amount: missing, poolId: null, ticketId: null, memo: 'Earlier activity' });
        d.ledger = rows;
        d.wallet = { realMoney: s.wallet.real_money_enabled === true, payments: s.wallet.payments || [], minDeposit: +s.wallet.min_deposit || 0, minWithdrawal: +s.wallet.min_withdrawal || 0, feeBps: +s.wallet.withdrawal_fee_bps || 0 };
      }
      d.notifications = (s.notifications || []).map(n => ({ id: 'n' + n.id, serverId: n.id, userId: me ? me.id : '', at: t(n.created_at), title: n.title, body: n.body || '', link: String(n.link || '').replace(/\?id=/, '#'), read: !!n.read_at }));
      d.users = [...users.values()];
      d.loadedAt = Date.now();
      db = d; WP.db = db; save(); return db;
    },

    resetDemo() { try { if (store) store.removeItem(KEY); } catch (e) {} window.name = ''; seed(); }
  };

  /* ---------- boot ---------- */
  WP.boot = function () {
    if (liveFlag()) {
      try { db = JSON.parse(store.getItem(SKEY) || 'null'); } catch (e) { db = null; }
      if (!db || !db.live) db = emptyDb();
    } else {
      try { db = JSON.parse(readRaw() || 'null'); } catch (e) { db = null; }
      if (!db || db.version !== 2 || db.live) seed();
    }
    WP.db = db;
  };
  Object.assign(WP, { api, q, now, H, DAY, MIN, acct, balanceOf: balance, initials, save: () => save() });
  Object.defineProperty(WP, 'db', { get: () => db, set: v => { db = v; }, configurable: true });
})();
