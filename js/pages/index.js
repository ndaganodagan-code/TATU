/* Landing page */
WP.page('index.html', main => {
  const { q, db, fmt, esc } = WP, E = WPEngine, C = WP_CONFIG, now = WP.now();
  const pub = db.pools.filter(p => p.type === 'public' && q.canSeePool(p, q.me()));
  const open = pub.filter(p => E.canEnter(q.status(p))).sort((a, b) => a.lockAt - b.lockAt || a.entryFee - b.entryFee);
  const main5 = open.find(p => !p.subsetLabel && p.entryFee === 5000) || open.find(p => !p.subsetLabel) || open[0];
  const gw = main5 ? q.gw(main5.gwId) : db.gameWeeks[db.gameWeeks.length - 1];
  const gwFx = q.gwFixtures(gw.id).filter(f => f.published);
  const weekPools = open.filter(p => p.gwId === gw.id && !p.subsetLabel).sort((a, b) => a.entryFee - b.entryFee);
  const special = open.filter(p => p.subsetLabel);
  const entriesWeek = weekPools.reduce((a, p) => a + q.poolTickets(p).length, 0);
  let teaser = {}; try { teaser = JSON.parse(sessionStorage.getItem('wp-teaser') || '{}'); } catch (e) {}
  const stubFx = (gwFx.filter(f => f.status === 'scheduled' && f.kickoff > now).length ? gwFx.filter(f => f.status === 'scheduled' && f.kickoff > now) : gwFx).slice(0, 4);
  const ex = E.potBreakdown(5000, 40, C.rules.platformFeeBps), exTie = E.splitPrize(ex.prize, 2);
  const b5 = main5 ? E.potBreakdown(main5.entryFee, q.poolTickets(main5).length, C.rules.platformFeeBps) : null;

  // Home page match lists: a few results and upcoming matches, the rest behind "See all".
  const shown = db.fixtures.filter(f => f.published !== false);
  const realFx = shown.some(f => f.providerRef);
  const pool = realFx ? shown.filter(f => f.providerRef) : shown;
  // Only finished games from each league's current match week, not older history.
  const results = E.currentWeekResults(pool, now);
  const upcoming = pool.filter(f => f.status === 'scheduled' && f.kickoff > now).sort((a, b) => a.kickoff - b.kickoff);
  const matchList = (id, title, list, first, empty) => `
    <div class="card"><div class="row between"><h2 style="margin:0">${title}</h2>${!realFx ? WP.sampleTag() : ''}</div>
      ${list.length ? `<ul class="fxlist">${list.slice(0, first).map(f => WP.fixtureRow(f)).join('')}</ul>
      ${list.length > first ? `<ul class="fxlist" id="more-${id}" hidden>${list.slice(first).map(f => WP.fixtureRow(f)).join('')}</ul>
      <button class="btn ghost block" style="margin-top:12px" data-more="${id}" aria-expanded="false" aria-controls="more-${id}">See all ${list.length} ${id === 'results' ? 'results' : 'matches'}</button>` : ''}` : `<p class="empty">${empty}</p>`}
    </div>`;
  // This match week's results, under a heading per league. Each league shows its first
  // few games; the rest are behind its own "See all".
  const resultsByLeague = list => `
    <div class="card"><div class="row between"><h2 style="margin:0">This match week's results</h2>${!realFx ? WP.sampleTag() : ''}</div>
      ${list.length ? E.groupByLeague(list).map((g, i) => `
        <section class="lg-group" aria-labelledby="lg-${i}">
          <h3 id="lg-${i}" class="lg-head">${esc(g.league || 'Other matches')} <span class="muted">· ${g.fixtures.length}</span></h3>
          <ul class="fxlist">${g.fixtures.slice(0, 3).map(f => WP.fixtureRow(f)).join('')}</ul>
          ${g.fixtures.length > 3 ? `<ul class="fxlist" id="more-res${i}" hidden>${g.fixtures.slice(3).map(f => WP.fixtureRow(f)).join('')}</ul>
          <button class="btn ghost small" style="margin-top:8px" data-more="res${i}" aria-expanded="false" aria-controls="more-res${i}">See all ${g.fixtures.length} ${esc(g.league || '')} results</button>` : ''}
        </section>`).join('') : '<p class="empty">No finished games in this match week yet.</p>'}
    </div>`;

  main.className = '';
  main.innerHTML = `
  <section class="hero band"><img class="loops" src="${esc(C.brand.logoMark)}" alt=""><div class="in">
    <div>
      <h1>Call every match. <span>Share the pot.</span></h1>
      <p class="lead">Pick Home, Draw or Away for each fixture in the game week. The ticket with the most correct calls takes the prize pot. Ties split it equally. No odds, just your football brain.</p>
      <div class="row"><a class="btn primary" href="${main5 ? 'ticket.html#' + esc(main5.id) : 'pools.html'}">Make your picks ${WP.icon('arrow')}</a><button type="button" class="btn ghost-l" data-how aria-expanded="false" aria-controls="how">How it works</button></div>
      <div class="hero-stats">
        <div><b data-count="${open.length}">${open.length}</b>open pools</div>
        <div><b>${main5 ? fmt.countdown(main5.lockAt - now) : '–'}</b>until ${esc(gw.name)} locks</div>
        <div><b data-count="${entriesWeek}">${fmt.num(entriesWeek)}</b>${db.live ? 'entries' : 'sample entries'} this week</div>
      </div>
    </div>
    <div class="stub" aria-label="Try a quick ticket">
      <div class="stub-head"><b>${esc(gw.name)}</b><small>Tap 1, X or 2</small>${stubFx.some(f => f.sample) ? WP.sampleTag('Sample fixtures') : ''}</div>
      ${stubFx.map(f => `<div class="stub-row"><div class="m">${esc(f.home)} v ${esc(f.away)}<small>${fmt.when(f.kickoff)}</small></div>
        <div class="mini" role="group" aria-label="${esc(f.home)} versus ${esc(f.away)}">${['H', 'D', 'A'].map((k, i) => `<button type="button" data-f="${esc(f.id)}" data-k="${k}" aria-pressed="${teaser[f.id] === k}" aria-label="${k === 'H' ? esc(f.home) + ' win' : k === 'A' ? esc(f.away) + ' win' : 'Draw'}">${['1', 'X', '2'][i]}</button>`).join('')}</div></div>`).join('')}
      <div class="stub-foot"><span>${main5 ? 'Prize so far, ' + fmt.ugx(main5.entryFee) + ' pool' : 'Prize pools open soon'}<br><b ${b5 ? `data-count="${b5.prize}" data-fmt="ugx"` : ''}>${b5 ? fmt.ugx(b5.prize) : ''}</b></span>${main5 ? `<a class="btn dark small" href="ticket.html#${esc(main5.id)}">Finish ticket</a>` : ''}</div>
    </div>
  </div></section>

  <div class="wrap">
    <div class="demo-note" role="note">${WP.icon('info')}<span><strong>Play money only.</strong> Every balance, entry and prize on TATU is simulated${db.live ? '' : ', and clubs, fixtures and players are sample data'}. Real-money play stays switched off until the operator has the licences and approvals Uganda requires.</span></div>
  </div>

  <section class="wrap" id="how" hidden>
    <div class="pagehead"><div><h2>How a pool works</h2><p>One ticket per pool. Every pool has its own pot, so players at different entry levels never share a prize.</p></div></div>
    <div class="how">
      <div><span class="k" style="background:var(--lime)">1</span><h3>Pick every fixture</h3><p>Choose Home win, Draw or Away win for each match. Results count after 90 minutes plus stoppage time.</p></div>
      <div><span class="k" style="background:var(--teal)">X</span><h3>Locks at kick-off</h3><p>The pool locks automatically the moment its first match starts. After that nobody can join, edit or swap a ticket.</p></div>
      <div><span class="k" style="background:var(--lilac)">2</span><h3>Most correct wins</h3><p>Each correct call scores one point. The top score takes the prize; ties split it equally.</p></div>
      <div><span class="k" style="background:var(--gold)">Σ</span><h3>Every entry in the pot</h3><p>Example: 40 entries × UGX 5,000 = a ${fmt.ugx(ex.prize)} prize pot, or ${fmt.ugx(exTie.share)} each if two tie. Winnings land in your balance in full.</p></div>
    </div>
  </section>

  <section class="wrap">
    <div class="pagehead"><div><h2>${esc(gw.name)} public pools</h2><p>Six entry levels. Pick the one that suits you, or play several.</p></div><a class="btn ghost" href="pools.html">All pools</a></div>
    ${weekPools.length ? `<div class="grid">${weekPools.map(WP.poolCard).join('')}</div>` : '<p class="empty">No public pools are open right now.</p>'}
    ${special.length ? `<h3 style="margin-top:28px">Specials</h3><div class="grid">${special.map(WP.poolCard).join('')}</div>` : ''}
  </section>

  <section class="wrap">
    <div class="split">
      <div class="stack-gap">
        ${resultsByLeague(results)}
        ${matchList('upcoming', 'Coming up', upcoming, 10, 'No upcoming matches yet.')}
        <p class="fine">Times in East Africa Time (${esc(C.tzLabel)}). ${realFx ? 'Fixtures and scores from ' + esc((WP.db.feed || {}).provider || 'the data provider') + '. Results count after 90 minutes plus stoppage time.' : 'Sample clubs, not real teams.'}</p>
      </div>
      <div class="stack-gap">
        <div class="callout"><div><h2>Run a pool with your friends</h2><p>Make a private group, share the invite code, pick the fixtures and set your own entry fee. Same fair rules, only your crew can see it.</p></div><div class="row"><a class="btn dark" href="groups.html#create">Create a group</a><a class="btn ghost" href="groups.html#join" style="border-color:#0D1A2C">Join with a code</a></div></div>
        <div class="card"><h3>${WP.icon('shield')} Play it as a game</h3><p>${C.rules.minAge}+ only. Set a weekly entry limit or take a break from your profile at any time. If football predictions stop being fun, stop and talk to someone you trust.</p><a href="help.html#responsible">Responsible play</a></div>
      </div>
    </div>
  </section>`;

  main.querySelectorAll('[data-more]').forEach(b => b.addEventListener('click', () => {
    const list = main.querySelector('#more-' + b.dataset.more), open = list.hidden;
    list.hidden = !open;
    b.setAttribute('aria-expanded', open);
    b.textContent = open ? 'Show fewer' : b.dataset.label;
  }));
  main.querySelectorAll('[data-more]').forEach(b => { b.dataset.label = b.textContent; });

  const howBtn = main.querySelector('[data-how]'), how = main.querySelector('#how');
  const showHow = open => {
    how.hidden = !open;
    howBtn.setAttribute('aria-expanded', open);
    howBtn.textContent = open ? 'Hide how it works' : 'How it works';
    if (open) how.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  howBtn.addEventListener('click', () => showHow(how.hidden));
  if (location.hash === '#how') showHow(true);

  main.querySelectorAll('.mini button').forEach(b => b.addEventListener('click', () => {
    const f = b.dataset.f;
    b.parentElement.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
    teaser[f] = b.dataset.k;
    try { sessionStorage.setItem('wp-teaser', JSON.stringify(teaser)); } catch (e) {}
  }));
});
