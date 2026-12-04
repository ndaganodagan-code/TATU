/* Pool details and entry summary */
WP.rulesList = (p) => {
  const r = p.rules, f = WP.fmt;
  return `<ul class="prose" style="padding-left:20px;margin:0">
    <li><b>Scoring:</b> one point for each correct Home win, Draw or Away win. No odds, no multipliers.</li>
    <li><b>Winner:</b> the ticket with the most correct predictions wins the prize amount.</li>
    <li><b>Ties:</b> the prize is divided equally between every ticket on the top score.${r.remainderPolicy === 'platform' ? ' Any indivisible shillings go to the platform rounding account and are shown on the results page.' : ''}</li>
    <li><b>Prize:</b> every entry goes into the prize pot, and winnings are credited to your balance in full.</li>
    <li><b>One ticket</b> per player in this pool (${r.maxTicketsPerPool}). You can edit it until the pool locks.</li>
    <li><b>Lock:</b> ${r.lockLeadMinutes ? r.lockLeadMinutes + ' minutes before the first included match' : 'automatically when the first included match kicks off'}. After that nobody can join, edit or replace a ticket.</li>
    <li><b>Results:</b> outcome after 90 minutes plus stoppage time. Extra time and penalties don't count.</li>
    <li><b>Postponed, abandoned or cancelled matches</b> are excluded from scoring and your ticket is left unchanged. ${r.refundIfAllVoid ? 'If every match in the pool is void, entries are credited back.' : 'Entries are not credited back.'}</li>
    <li><b>Points:</b> 1 point per correct pick. The leaderboard shows points only; other players' picks stay private.</li><li><b>Payouts</b> are calculated once every result is confirmed.</li></ul>`;
};
WP.page('pool.html', main => {
  const { q, esc, fmt } = WP, E = WPEngine;
  const me = q.me(), p = q.pool(WP.hash());
  if (!p || !q.canSeePool(p, me)) {
    main.innerHTML = `<section class="card center gate"><h2>Pool not found</h2><p>This pool doesn't exist, or it's a private pool and you're not a member of its group.</p><a class="btn primary" href="pools.html">See public pools</a></section>`; return;
  }
  const st = q.status(p), fx = q.poolFixtures(p), tickets = q.poolTickets(p), mine = me && q.myTicket(p, me.id);
  // While the pool is open, show every match with its Home / Draw / Away options straight away.
  if (!p.suspended && E.canEnter(st) && WP.ticketBuilder) {
    return WP.ticketBuilder(main, { guest: true, extra: `<section class="card" style="margin-top:18px"><h2>Pool rules</h2>${WP.rulesList(p)}<p class="fine" style="margin-top:12px"><a href="help.html#rules">Full rules</a></p></section>` });
  }
  const g = p.groupId && q.group(p.groupId), gw = q.gw(p.gwId);
  const voids = fx.filter(E.isVoid).length;
  let cta;
  if (p.suspended) cta = `<p class="demo-note">${WP.icon('info')}<span>Suspended by an administrator. ${esc(p.suspendReason || '')}</span></p>`;
  else if (E.canEnter(st)) cta = !me ? `<a class="btn primary block" href="auth.html#signin" data-ret>Log in to enter</a>` : mine ? `<a class="btn primary block" href="ticket.html#${esc(p.id)}">View or edit your ticket</a><p class="fine">Edits are free until the lock time.</p>` : `<a class="btn primary block" href="ticket.html#${esc(p.id)}">Make your picks ${WP.icon('arrow')}</a><p class="fine">You'll review the ticket and fee before anything is taken from your simulated balance.</p>`;
  else if (st === 'settled' || st === 'refunded') cta = `<a class="btn primary block" href="results.html#${esc(p.id)}">Results and payouts</a>`;
  else cta = `<p class="fine">${WP.icon('lock')} Pool locked ${fmt.when(p.lockAt)}. No new entries or edits.</p><a class="btn primary block" href="leaderboard.html#${esc(p.id)}">Live leaderboard</a>`;
  main.innerHTML = `
  <div class="crumbs"><a href="pools.html">Pools</a> / ${g ? `<a href="group.html#${esc(g.id)}">${esc(g.name)}</a> / ` : ''}${esc(gw.name)}</div>
  <div class="pagehead"><div><div class="row" style="margin-bottom:8px">${WP.chip(st)}${p.type === 'private' ? `<span class="tag-priv">${WP.icon('lock')}Private pool</span>` : '<span class="tag-priv">Public pool</span>'}${p.sample ? WP.sampleTag() : ''}</div>
    <h1>${esc(p.name)}</h1><p>${fx.length} fixtures on this ticket${p.subsetLabel ? ' · <strong>' + esc(p.subsetLabel) + '</strong>' : ' · all fixtures in ' + esc(gw.name)}${voids ? ' · ' + voids + ' void, excluded from scoring' : ''}.</p></div>
    <div class="row"><button class="btn ghost" id="share">${WP.icon('share')} ${p.type === 'private' ? 'Copy pool link for members' : 'Share pool'}</button>${['live', 'closed', 'review'].includes(st) ? `<a class="btn ghost" href="leaderboard.html#${esc(p.id)}">Leaderboard</a>` : ''}</div></div>
  <div class="split">
    <div class="stack-gap">
      <section class="card"><div class="row between"><h2 style="margin:0">Fixtures</h2><span class="muted">Times in EAT</span></div><ul class="fxlist">${fx.map(f => WP.fixtureRow(f)).join('')}</ul></section>
      <section class="card"><h2>Pool rules</h2>${WP.rulesList(p)}<p class="fine" style="margin-top:12px">Rules are fixed when the pool is created and recorded in the audit log. <a href="help.html#rules">Full rules</a></p></section>
    </div>
    <aside class="sticky stack-gap">
      <section class="card">
        <div class="row between"><div class="pc-fee"><small>Entry fee</small><strong>${fmt.ugx(p.entryFee)}</strong></div><div style="text-align:right"><small class="muted">${E.canEnter(st) ? 'Locks in' : 'Locked'}</small><div style="font:850 22px var(--head)">${E.canEnter(st) ? fmt.countdown(p.lockAt - WP.now()) : WP.icon('lock')}</div></div></div>
        <dl class="kv" style="margin:14px 0"><dt>Deadline</dt><dd>${fmt.when(p.lockAt)}</dd><dt>Fixtures</dt><dd>${fx.length}${p.subsetLabel ? ' (subset)' : ''}</dd><dt>Scoring</dt><dd>1 point per correct call</dd><dt>Tie rule</dt><dd>Prize split equally</dd><dt>Your ticket</dt><dd>${mine ? WP.icon('check') + ' Entered ' + fmt.when(mine.createdAt) : 'Not entered'}</dd></dl>
        ${WP.breakdown(p, tickets.length)}
        ${cta}
      </section>
    </aside>
  </div>`;
  const ret = main.querySelector('[data-ret]'); if (ret) ret.onclick = () => { try { sessionStorage.setItem('wp-return', 'ticket.html#' + p.id); } catch (e) {} };
  main.querySelector('#share').onclick = () => WP.copy(WP.link('pool.html#' + p.id));
});
