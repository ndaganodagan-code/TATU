/* Results and payout breakdown */
WP.page('results.html', main => {
  const { q, esc, fmt } = WP, E = WPEngine;
  const me = q.me(), p = q.pool(WP.hash());
  if (!p || !q.canSeePool(p, me)) { main.innerHTML = `<section class="card center gate"><h2>Pool not found</h2><a class="btn primary" href="pools.html">Browse pools</a></section>`; return; }
  const fx = q.poolFixtures(p), s = p.settlement, st = q.status(p);
  if (!s) {
    main.innerHTML = `<section class="card center gate"><div class="row center">${WP.chip(st)}</div><h2>Results aren't final yet</h2><p>Payouts are calculated once every result is confirmed, for every match in ${esc(p.name)}: automatically a few hours after full time, or by an administrator.</p><a class="btn primary" href="leaderboard.html#${esc(p.id)}">Live leaderboard</a></section>`; return;
  }
  const nameOf = id => { const u = q.user(id); return u ? (me && u.id === me.id ? 'You' : u.name) : 'Player'; };
  const mine = me && q.myTicket(p, me.id) || (me && WP.db.tickets.find(t => t.poolId === p.id && t.userId === me.id));
  const b = s.breakdown, admin = q.user(s.by);
  const myRank = mine && s.ranks.find(r => r.ticketId === mine.id);
  const myWin = mine && s.winners.find(w => w.ticketId === mine.id);
  main.innerHTML = `
  <div class="crumbs"><a href="pool.html#${esc(p.id)}">${esc(p.name)}</a> / Results</div>
  <div class="pagehead"><div><div class="row" style="margin-bottom:8px">${WP.chip(st)}${p.sample ? WP.sampleTag() : ''}</div><h1>Results and payouts</h1><p>${esc(p.name)} · settled ${fmt.stamp(s.at)} by ${esc(admin ? admin.name : 'admin')}. Read-only.</p></div></div>
  <p class="demo-note">${WP.icon('info')}<span><strong>Play money only.</strong> Amounts below are simulated and cannot be withdrawn.</span></p>
  ${mine ? `<section class="card" style="margin-top:16px;border:2px solid ${myWin ? 'var(--gold)' : 'var(--line)'}"><div class="row between"><div><h2 style="margin:0">${myWin ? 'You won ' + fmt.ugx(myWin.amount) + ' (simulated)' : s.type === 'refund' ? 'Your entry was credited back' : 'You finished ' + (myRank ? ordinal(myRank.rank) : '')}</h2><p class="muted" style="margin:0">${myRank ? myRank.correct + ' of ' + s.countingFixtures + ' correct' : ''}${myWin && s.winners.length > 1 ? ' · shared first place with ' + (s.winners.length - 1) + ' other' + (s.winners.length > 2 ? 's' : '') : ''}</p></div><a class="btn ghost" href="tickets.html#${esc(mine.id)}">Your ticket</a></div></section>` : ''}
  <div class="split" style="margin-top:16px">
    <div class="stack-gap">
      <section class="card"><h2>Payout breakdown</h2>
        ${s.type === 'refund' ? `<p>Every fixture in this pool was void (${esc(s.reason || 'postponed, abandoned or cancelled')}). Under the published rules, each entry of ${fmt.ugx(p.entryFee)} was credited back. No fee was taken.</p>` : `
        <div class="bd">
          <div class="bd-row"><span>Entries × entry fee</span><b>${fmt.num(b.entries)} × ${fmt.ugx(b.entryFee)}</b></div>
          <div class="bd-row"><span>Total entry pot</span><b>${fmt.ugx(b.pot)}</b></div>
          ${b.platformFee ? `<div class="bd-row minus"><span>Platform fee (${fmt.pct(b.feeBps)})</span><b>${fmt.ugx(-b.platformFee)}</b></div>` : ''}
          <div class="bd-row total"><span>Prize pot</span><b>${fmt.ugx(b.prize)}</b></div>
          <div class="bd-row"><span>Top score</span><b>${s.topScore} of ${s.countingFixtures} correct</b></div>
          <div class="bd-row"><span>Winning tickets</span><b>${s.winners.length}</b></div>
          <div class="bd-row"><span>${s.winners.length > 1 ? 'Equal share each (' + fmt.ugx(b.prize) + ' ÷ ' + s.winners.length + ')' : 'Winner receives'}</span><b class="gold">${fmt.ugx(s.share)}</b></div>
          <div class="bd-row"><span>Rounding remainder (to platform rounding account)</span><b>${fmt.ugx(s.remainder)}</b></div>
        </div>
        <p class="fine">Credited to winners' balances in full. ${s.voidFixtures ? s.voidFixtures + ' void fixture(s) were excluded from scoring.' : ''}</p>`}
      </section>
      ${s.type !== 'refund' ? `<section class="card"><h2>Winners</h2><ul class="list">${s.winners.map(w => `<li>${WP.avatar(q.user(w.userId))}<span class="grow"><b>${esc(nameOf(w.userId))}</b><div class="sub">${w.correct}/${s.countingFixtures} correct</div></span><b class="gold num">${fmt.ugx(w.amount)}</b></li>`).join('')}</ul></section>` : ''}
      <section class="card"><h2>Confirmed match results</h2><div class="scroll"><table class="stack"><thead><tr><th>Fixture</th><th>Result (90′+)</th><th>Source</th><th>Confirmed</th></tr></thead><tbody>
        ${fx.map(f => `<tr><td><b>${esc(f.home)} v ${esc(f.away)}</b><div class="fine">${fmt.when(f.kickoff)}</div></td><td>${E.isVoid(f) ? WP.chip(f.status) + ' excluded' : '<b>' + esc(WP.scoreText(f)) + '</b> · ' + fmt.pick(E.outcomeOf(f.result))}</td><td class="fine">${f.result ? esc(f.result.source) + '<br>entered ' + fmt.stamp(f.result.enteredAt) : esc(f.statusNote || '')}</td><td class="fine">${f.result && f.result.confirmedAt ? fmt.stamp(f.result.confirmedAt) + '<br>by ' + esc((q.user(f.result.confirmedBy) || {}).name || 'admin') : '–'}</td></tr>`).join('')}</tbody></table></div></section>
    </div>
    <aside class="stack-gap"><section class="card"><h2>Final standings</h2><div class="scroll"><table><thead><tr><th>Rank</th><th>Player</th><th class="num">Correct</th><th class="num">Payout</th></tr></thead><tbody>
      ${s.ranks.map(r => { const w = s.winners.find(x => x.ticketId === r.ticketId); return `<tr class="${me && r.userId === me.id ? 'me' : ''}"><td class="rank">${r.rank}</td><td>${esc(nameOf(r.userId))}</td><td class="num">${r.correct}</td><td class="num">${w ? '<b class="gold">' + fmt.ugx(w.amount) + '</b>' : '–'}</td></tr>`; }).join('') || '<tr><td colspan="4" class="muted">No ranked tickets.</td></tr>'}</tbody></table></div></section>
    ${(p.settlementHistory || []).length ? `<section class="card"><h3>Correction history</h3><ul class="list">${p.settlementHistory.map(h => `<li><span class="grow">Settlement of ${fmt.stamp(h.at)} reversed ${fmt.stamp(h.reversedAt)}<div class="sub">Reason: ${esc(h.reason)}</div></span></li>`).join('')}</ul></section>` : ''}
    </aside>
  </div>`;
  function ordinal(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
});
