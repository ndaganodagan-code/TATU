/* Live pool status and leaderboard */
WP.page('leaderboard.html', main => {
  const { q, esc, fmt } = WP, E = WPEngine;
  const me = q.me(), p = q.pool(WP.hash());
  if (!p || !q.canSeePool(p, me)) { main.innerHTML = `<section class="card center gate"><h2>Pool not found</h2><p>It may be private to a group you're not in.</p><a class="btn primary" href="pools.html">Browse pools</a></section>`; return; }
  const st = q.status(p), fx = q.poolFixtures(p), tickets = q.poolTickets(p);
  const b = E.potBreakdown(p.entryFee, tickets.length, p.rules.platformFeeBps);
  const decided = fx.filter(f => !E.isVoid(f) && f.result && f.result.home != null).length, confirmed = fx.filter(f => !E.isVoid(f) && f.result && f.result.confirmedAt).length, counting = fx.filter(f => !E.isVoid(f)).length;
  const locked = !E.canEnter(st);
  const ranks = locked ? q.standings(p) : [];
  const winners = ranks.filter(r => r.rank === 1).length;
  const nameOf = id => { const u = q.user(id); return u ? (me && u.id === me.id ? 'You' : u.name) : 'Player'; };
  const counts = locked ? q.pickCounts(p) : {};
  const dist = f => counts[f.id] || { H: 0, D: 0, A: 0 };
  main.innerHTML = `
  <div class="crumbs"><a href="pool.html#${esc(p.id)}">${esc(p.name)}</a> / Leaderboard</div>
  <div class="pagehead"><div><div class="row" style="margin-bottom:8px">${WP.chip(st)}${p.sample ? WP.sampleTag() : ''}</div><h1>Live pool status</h1><p>${esc(p.name)}${p.subsetLabel ? ' · ' + esc(p.subsetLabel) : ''}</p></div>
    ${p.settlement ? `<a class="btn primary" href="results.html#${esc(p.id)}">Results and payouts</a>` : ''}</div>
  <div class="stats">
    <div class="stat"><small>Entries</small><b>${fmt.num(tickets.length)}</b></div>
    <div class="stat"><small>Prize pot</small><b class="gold">${fmt.ugx(b.prize)}</b></div>
    <div class="stat"><small>Fixtures</small><b>${fx.length}</b></div>
    <div class="stat"><small>Results in / confirmed</small><b>${decided}/${counting} · ${confirmed}/${counting}</b></div>
  </div>
  ${!locked ? `<section class="card center" style="margin-top:16px">${WP.icon('lock', 'big')}<h2>Leaderboard opens at lock time</h2><p>Standings with points appear when the pool locks at ${fmt.when(p.lockAt)}. Other players' picks always stay private. ${tickets.length} entries so far.</p><a class="btn primary" href="ticket.html#${esc(p.id)}">Make your picks</a></section>` : `
  ${!p.settlement ? `<p class="demo-note" style="margin-top:16px">${WP.icon('info')}<span><strong>Provisional standings.</strong> Based on live and unconfirmed results. Final standings and the payout come once every result is confirmed, automatically a few hours after full time or by an administrator. ${winners > 1 ? winners + ' tickets currently share first place; the prize would be split ' + winners + ' ways (' + fmt.ugx(E.splitPrize(b.prize, winners).share) + ' each).' : ''}</span></p>` : ''}
  <div class="split" style="margin-top:16px">
    <section class="card"><div class="row between"><h2 style="margin:0">Leaderboard</h2><span class="muted">${ranks.length} player${ranks.length === 1 ? '' : 's'} · 1 point per correct pick</span></div>
      <div class="scroll"><table><thead><tr><th>Rank</th><th>Player</th><th class="num">Points</th><th class="num">Decided</th></tr></thead><tbody>
      ${ranks.map(r => `<tr class="${me && r.ticket.userId === me.id ? 'me' : ''}"><td class="rank">${r.rank === 1 ? '' + WP.icon('pools') + ' ' : ''}${r.rank}${ranks.filter(x => x.rank === r.rank).length > 1 ? '<span class="sr"> tied</span><small class="muted">=</small>' : ''}</td>
        <td><span class="who">${WP.avatar(q.user(r.ticket.userId))}${esc(nameOf(r.ticket.userId))}${me && r.ticket.userId === me.id ? ' <a class="fine" href="tickets.html#' + esc(r.ticket.id) + '">your picks</a>' : ''}</span></td>
        <td class="num"><b>${r.correct}</b></td><td class="num">${r.counted}/${counting}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No entries in this pool.</td></tr>'}</tbody></table></div>
      <p class="fine">Each correct pick is 1 point. Ties share a rank (marked =). Other players' picks stay private; only totals are shown.</p></section>
    <aside class="stack-gap"><section class="card"><h2>Match results</h2><ul class="fxlist">${fx.map(f => WP.fixtureRow(f, f.result && !f.result.confirmedAt && f.status === 'final' ? '<span class="chip st-review">◌ Awaiting confirmation</span>' : '')).join('')}</ul></section>
      <section class="card"><h3>How the pool picked</h3>${fx.filter(f => !E.isVoid(f)).map(f => { const c = dist(f), n = (c.H + c.D + c.A) || 1; return `<div style="margin:10px 0"><div class="fine"><b>${esc(f.home)} v ${esc(f.away)}</b></div>${['H', 'D', 'A'].map(k => `<div style="display:grid;grid-template-columns:44px minmax(0,1fr) 40px;gap:8px;align-items:center;font-size:13px"><span>${fmt.pick(k)}</span><span style="background:var(--card-2);border-radius:6px;height:10px"><span style="display:block;height:10px;border-radius:6px;width:${Math.round(c[k] / n * 100)}%;background:${k === 'H' ? 'var(--lime-2)' : k === 'D' ? 'var(--teal)' : 'var(--lilac)'}"></span></span><span class="num">${Math.round(c[k] / n * 100)}%</span></div>`).join('')}</div>`; }).join('')}</section></aside>
  </div>`}`;
});
