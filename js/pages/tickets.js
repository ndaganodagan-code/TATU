/* Ticket confirmation, history and detail */
WP.markHtml = (d) => {
  const m = { correct: ['check', 'Correct'], wrong: ['cross', 'Wrong'], void: ['minus', 'Void'], pending: ['clock', 'Pending'] }[d.state];
  return '<span class="mark ' + d.state + '">' + WP.icon(m[0]) + m[1] + (d.provisional ? ' (provisional)' : '') + '</span>';
};
WP.ticketTable = (t, p, provisional) => {
  const { esc, fmt } = WP, E = WPEngine, fx = WP.q.poolFixtures(p);
  const s = E.scoreTicket(t.picks, fx, { provisional });
  return `<div class="scroll"><table class="stack"><thead><tr><th>Fixture</th><th>Your pick</th><th>Result</th><th>Mark</th></tr></thead><tbody>
    ${s.details.map((d, i) => { const f = fx[i]; return `<tr><td><b>${esc(f.home)} v ${esc(f.away)}</b><div class="fine">${fmt.when(f.kickoff)}</div></td>
      <td><span class="pickpill ${d.state === 'correct' || d.state === 'wrong' ? d.state : ''}">${fmt.pick(d.pick)}</span></td>
      <td>${E.isVoid(f) ? WP.chip(f.status) : WP.scoreText(f) ? `<b>${esc(WP.scoreText(f))}</b> · ${fmt.pick(d.outcome || E.outcomeOf(f.result || f.live))}` : WP.chip(WP.fixtureState(f))}</td>
      <td>${WP.markHtml(d)}</td></tr>`; }).join('')}</tbody></table></div>`;
};
WP.page('tickets.html', main => {
  const { q, db, esc, fmt } = WP, E = WPEngine;
  const me = q.me();
  if (!me) { main.innerHTML = WP.signInPrompt('see your tickets'); return; }
  const id = WP.hash(), t = id && q.ticket(id);
  if (t && t.userId === me.id) {
    const p = q.pool(t.poolId), st = q.status(p), fx = q.poolFixtures(p);
    const s = E.scoreTicket(t.picks, fx, { provisional: !p.settlement });
    const win = p.settlement && p.settlement.winners && p.settlement.winners.find(w => w.ticketId === t.id);
    main.innerHTML = `
    <div class="crumbs"><a href="tickets.html">My tickets</a> / ${esc(p.name)}</div>
    <div class="pagehead"><div><div class="row" style="margin-bottom:8px">${WP.chip(st)}${t.refundedAt ? '<span class="tag-priv">Entry credited back</span>' : ''}</div><h1>Your ticket</h1><p>${esc(p.name)} · ticket <code>${esc(t.id)}</code> · entered ${fmt.stamp(t.createdAt)}${t.revisions.length ? ' · edited ' + t.revisions.length + '×, last ' + fmt.stamp(t.updatedAt) : ''}</p></div>
      <div class="row">${E.canEnter(st) ? `<a class="btn primary" href="ticket.html#${esc(p.id)}">Edit picks</a>` : ''}${st === 'settled' ? `<a class="btn primary" href="results.html#${esc(p.id)}">Results and payout</a>` : ''}<a class="btn ghost" href="leaderboard.html#${esc(p.id)}">Leaderboard</a></div></div>
    <div class="stats" style="margin-bottom:16px">
      <div class="stat"><small>${p.settlement ? 'Final score' : 'Score so far'}</small><b>${s.correct} / ${s.counted || 0}</b></div>
      <div class="stat"><small>Fixtures</small><b>${fx.length}${s.voided ? ' (' + s.voided + ' void)' : ''}</b></div>
      <div class="stat"><small>Entry (simulated)</small><b>${fmt.ugx(p.entryFee)}</b></div>
      <div class="stat"><small>${win ? 'Simulated payout' : 'Status'}</small><b class="${win ? 'gold' : ''}">${win ? fmt.ugx(win.amount) : esc(fmt.statusLabel(st))}</b></div></div>
    ${!p.settlement && !E.canEnter(st) ? '<p class="demo-note">' + WP.icon('info') + '<span>Marks are <strong>provisional</strong> until an administrator confirms every result.' + (WP.db.live ? '' : ' Live scores are sample data.') + '</span></p><br>' : ''}
    ${E.canEnter(st) ? '<p class="demo-note">' + WP.icon('info') + '<span>Results appear here after kick-off. You can change your picks until ' + fmt.when(p.lockAt) + '.</span></p><br>' : ''}
    <section class="card">${WP.ticketTable(t, p, !p.settlement)}</section>
    ${t.revisions.length ? `<section class="card"><h3>Edit history</h3><ul class="list">${t.revisions.map((r, i) => `<li><span class="grow">Version ${i + 1}, replaced ${fmt.stamp(r.at)}</span><span class="fine">${fx.map(f => fmt.pick(r.picks[f.id])[0] || '–').join(' ')}</span></li>`).join('')}</ul></section>` : ''}`;
    return;
  }
  const mine = db.tickets.filter(x => x.userId === me.id).sort((a, b) => b.createdAt - a.createdAt);
  const rows = mine.map(x => {
    const p = q.pool(x.poolId), st = q.status(p), s = E.scoreTicket(x.picks, q.poolFixtures(p), { provisional: !p.settlement });
    const w = p.settlement && p.settlement.winners && p.settlement.winners.find(v => v.ticketId === x.id);
    return { x, p, st, s, w };
  });
  const sec = (title, list) => list.length ? `<h2 style="margin-top:24px">${title}</h2><div class="card" style="padding:0 16px"><ul class="list">${list.map(({ x, p, st, s, w }) => `
    <li><span class="grow"><a href="tickets.html#${esc(x.id)}"><b>${esc(p.name)}</b></a><div class="sub">${WP.chip(st)} · ${q.poolFixtures(p).length} fixtures · ${fmt.ugx(p.entryFee)} · entered ${fmt.when(x.createdAt)}</div></span>
    <span style="text-align:right"><b style="font:850 20px var(--head)">${E.canEnter(st) ? '–' : s.correct + '/' + s.counted}</b>${w ? '<div class="gold" style="font-weight:700">' + fmt.ugx(w.amount) + '</div>' : ''}</span></li>`).join('')}</ul></div>` : '';
  main.innerHTML = `<div class="pagehead"><div><h1>My tickets</h1><p>Every ticket you've entered, with your score against the results. Settled tickets are read-only.</p></div><a class="btn primary" href="pools.html">Enter a pool</a></div>
    ${mine.length ? sec('Open: you can still edit', rows.filter(r => E.canEnter(r.st))) + sec('Locked and in progress', rows.filter(r => ['closed', 'live', 'review', 'suspended'].includes(r.st))) + sec('Settled', rows.filter(r => ['settled', 'refunded'].includes(r.st) || r.x.refundedAt)) : '<div class="empty">No tickets yet. <a href="pools.html">Pick a pool</a> and make your first calls.</div>'}`;
});
