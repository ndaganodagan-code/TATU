/* Prediction ticket builder: pick, review, confirm */
/* Shared builder: ticket.html uses it, and pool.html shows it directly while a pool is open.
   opts.guest lets logged-out visitors pick; they log in at the review step. opts.extra is HTML shown below. */
WP.ticketBuilder = function (main, opts = {}) {
  const { q, esc, fmt, api } = WP, E = WPEngine;
  const me = q.me(), p = q.pool(WP.hash());
  if (!me && !opts.guest) { try { sessionStorage.setItem('wp-return', location.href); } catch (e) {} main.innerHTML = WP.signInPrompt('make your picks'); return; }
  if (!p || !q.canSeePool(p, me)) { main.innerHTML = `<section class="card center gate"><h2>Pool not found</h2><p>It may be private to a group you're not in.</p><a class="btn primary" href="pools.html">Browse pools</a></section>`; return; }
  const fx = q.poolFixtures(p), st = q.status(p);
  const existing = me ? q.myTicket(p, me.id) : null;
  if (!E.canEnter(st)) {
    main.innerHTML = `<section class="card center gate">${WP.icon('lock', 'big')}<h2>This pool is ${esc(fmt.statusLabel(st).toLowerCase())}</h2><p>It locked ${fmt.when(p.lockAt)}. Tickets can't be created or changed after the lock time.</p><div class="row center">${existing ? `<a class="btn primary" href="tickets.html#${esc(existing.id)}">View your ticket</a>` : ''}<a class="btn ghost" href="leaderboard.html#${esc(p.id)}">Leaderboard</a></div></section>`; return;
  }
  let teaser = {}; try { teaser = JSON.parse(sessionStorage.getItem('wp-teaser') || '{}'); } catch (e) {}
  const picks = existing ? { ...existing.picks } : {};
  if (!existing) fx.forEach(f => { if (teaser[f.id] && !E.isVoid(f)) picks[f.id] = teaser[f.id]; });
  const needed = fx.filter(f => !E.isVoid(f));
  let stage = 'pick', confirmed = null;
  const count = () => needed.filter(f => picks[f.id]).length;
  const stepper = () => `<ol class="steps">${[['pick', 'Pick'], ['review', 'Review'], ['done', 'Confirmed']].map(([k, l], i) => `<li class="${stage === k ? 'on' : ''}" ${stage === k ? 'aria-current="step"' : ''}><span class="n">${i + 1}</span>${l}</li>`).join('')}</ol>`;
  const head = () => `<div class="crumbs"><a href="pools.html">Pools</a> / <a href="pool.html#${esc(p.id)}">${esc(p.name)}</a></div>${stepper()}`;

  function renderPick() {
    main.innerHTML = head() + `
    <div class="split"><div>
      <div class="tk">
        <div class="tk-head"><div><h2>${esc(p.name)}</h2><div style="color:#C9D3E3;font-size:14px">${fx.length} fixtures${p.subsetLabel ? ' · ' + esc(p.subsetLabel) : ''} · locks ${fmt.when(p.lockAt)}</div></div><span class="progress" id="prog" aria-live="polite">${count()} of ${needed.length} picked</span></div>
        <ul class="tk-rows">${fx.map((f, i) => `<li class="tk-row" id="row-${esc(f.id)}">${E.isVoid(f) ? `<div><b>${esc(f.home)} v ${esc(f.away)}</b></div><p class="voidrow">${WP.chip(f.status)} Excluded from scoring under the pool rules. No pick needed.</p>` : `
          <fieldset><legend><b>${i + 1}. ${esc(f.home)} v ${esc(f.away)}</b><span>${f.league ? esc(f.league) + ' · ' : ''}${fmt.when(f.kickoff)}${f.venue ? ' · ' + esc(f.venue) : ''}</span></legend>
          <div class="punch">${[['H', '1', 'Home win', f.home], ['D', 'X', 'Draw', 'Level after 90'], ['A', '2', 'Away win', f.away]].map(([k, sym, lbl, who]) => `
            <label><input type="radio" name="${esc(f.id)}" value="${k}" ${picks[f.id] === k ? 'checked' : ''} aria-label="${esc(lbl === 'Draw' ? 'Draw' : who + ' win')}"><span class="k" aria-hidden="true">${sym}</span><span aria-hidden="true">${lbl}</span><span class="who" aria-hidden="true">${esc(who)}</span></label>`).join('')}</div></fieldset>`}</li>`).join('')}</ul>
      </div>
      <div class="dockbar"><div class="txt"><b id="dockN">${count()} / ${needed.length}</b>${existing ? 'Editing your ticket · no extra charge' : 'Entry ' + fmt.ugx(p.entryFee) + ' (simulated)'}</div><button class="btn primary" id="toReview">${me ? 'Review ticket' : 'Log in to enter'} ${WP.icon('arrow')}</button></div>
    </div>
    <aside class="sticky stack-gap"><section class="card"><h3>Quick tools</h3><div class="row"><button class="btn ghost small" id="dip">Lucky dip for empty rows</button><button class="btn ghost small" id="clear">Clear all</button></div><p class="fine" style="margin-top:10px">1 = home win, X = draw, 2 = away win. Each result counts after 90 minutes plus stoppage time.</p></section>
      <section class="card"><h3>Before you enter</h3>${WP.breakdown(p, q.poolTickets(p).length)}</section></aside></div>${opts.extra || ''}`;
    const sync = () => { const pr = main.querySelector('#prog'), dn = main.querySelector('#dockN'); pr.textContent = count() + ' of ' + needed.length + ' picked'; dn.textContent = count() + ' / ' + needed.length; [pr, dn].forEach(el => { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }); };
    const keep = () => { if (!me) try { sessionStorage.setItem('wp-teaser', JSON.stringify(picks)); } catch (e) {} };
    main.querySelectorAll('.punch input').forEach(i => i.addEventListener('change', () => { picks[i.name] = i.value; keep(); sync(); }));
    main.querySelector('#dip').onclick = () => { needed.forEach(f => { if (!picks[f.id]) picks[f.id] = E.PICKS[Math.floor(Math.random() * 3)]; }); keep(); renderPick(); };
    main.querySelector('#clear').onclick = () => { needed.forEach(f => delete picks[f.id]); keep(); renderPick(); };
    main.querySelector('#toReview').onclick = () => {
      const miss = needed.find(f => !picks[f.id]);
      if (miss) { WP.toast('Pick every fixture first: ' + (needed.length - count()) + ' left.', 'err'); const r = main.querySelector('#row-' + CSS.escape(miss.id)); r.scrollIntoView({ block: 'center' }); r.querySelector('input').focus(); return; }
      if (!me) { keep(); try { sessionStorage.setItem('wp-return', location.pathname.split('/').pop() + '#' + p.id); } catch (e) {} location.href = 'auth.html#signin'; return; }
      stage = 'review'; render(); window.scrollTo(0, 0);
    };
  }

  function renderReview() {
    const bal = api.balance(me.id), n = q.poolTickets(p).length + (existing ? 0 : 1);
    main.innerHTML = head() + `
    <div class="split"><section class="card"><h2>Review your ticket</h2><p class="muted">${esc(p.name)} · ${fx.length} fixtures · locks ${fmt.when(p.lockAt)}</p>
      <div class="scroll"><table class="stack"><thead><tr><th>Fixture</th><th>Kick-off (EAT)</th><th>Your pick</th></tr></thead><tbody>
      ${fx.map(f => `<tr><td><b>${esc(f.home)} v ${esc(f.away)}</b></td><td class="nowrap">${fmt.when(f.kickoff)}</td><td>${E.isVoid(f) ? WP.chip(f.status) : `<span class="pickpill">${fmt.pick(picks[f.id])}</span> ${esc(fmt.pickLong(picks[f.id], f))}`}</td></tr>`).join('')}</tbody></table></div>
      <button class="btn ghost" id="back" style="margin-top:12px">Change picks</button></section>
    <aside class="sticky"><section class="card">
      <h3>${existing ? 'Save changes' : 'Confirm entry'}</h3>
      ${existing ? `<p>Your entry is already paid. Saving replaces your picks; the old version is kept in your ticket history.</p>` : `
      <dl class="kv"><dt>Entry fee</dt><dd class="num">${fmt.ugx(p.entryFee)}</dd><dt>Simulated balance now</dt><dd class="num">${fmt.ugx(bal)}</dd><dt>After entry</dt><dd class="num">${fmt.ugx(bal - p.entryFee)}</dd></dl>
      <h3 style="margin-top:16px">Pot if you enter now</h3>${WP.breakdown(p, n)}`}
      <label class="check" style="margin:12px 0"><input type="checkbox" id="ack"> <span>I've checked my picks. I understand this is a <strong>simulated demo entry</strong>: no real money is taken and prizes are not payable. My ticket can't be changed after ${fmt.when(p.lockAt)}.</span></label>
      <p class="form-err" id="err" role="alert"></p>
      <button class="btn primary block" id="go">${existing ? 'Save ticket' : 'Confirm simulated entry · ' + fmt.ugx(p.entryFee)}</button>
      ${!existing && bal < p.entryFee ? `<p class="fine">Not enough simulated balance. <a href="wallet.html">Add demo credit</a></p>` : ''}
    </section></aside></div>`;
    main.querySelector('#back').onclick = () => { stage = 'pick'; render(); };
    main.querySelector('#go').onclick = () => {
      const err = main.querySelector('#err');
      if (!main.querySelector('#ack').checked) { err.textContent = 'Tick the box to confirm.'; return; }
      const go = main.querySelector('#go'); go.disabled = true; err.textContent = '';
      Promise.resolve().then(() => existing ? api.updateTicket(existing.id, picks) : api.enterPool(p.id, picks)).then(t => {
        confirmed = t;
        try { sessionStorage.removeItem('wp-teaser'); } catch (e) {}
        stage = 'done'; WP.refresh(); window.scrollTo(0, 0);
      }, x => { go.disabled = false; err.textContent = x.userFacing ? x.message : 'Something went wrong.'; });
    };
  }

  function renderDone() {
    const t = confirmed, edited = t.revisions && t.revisions.length > 0;
    main.innerHTML = head() + `
    <section class="card center" style="max-width:640px;margin:auto">
      <div style="font:900 56px var(--head);color:var(--ok)" aria-hidden="true">✓</div>
      <h1>${edited ? 'Ticket updated' : 'You\'re in'}</h1>
      <p>${esc(p.name)} · ticket <code>${esc(t.id)}</code></p>
      <p class="muted">${edited ? 'Your new picks are saved.' : fmt.ugx(p.entryFee) + ' simulated entry recorded in your wallet ledger.'} You can edit until ${fmt.when(p.lockAt)}.</p>
      <div class="demo-note" style="text-align:left;margin:14px 0">${WP.icon('info')}<span><strong>Play money only.</strong> No real money is taken and prizes are not payable.</span></div>
      <div class="row center"><a class="btn primary" href="tickets.html#${esc(t.id)}">View ticket</a><button class="btn ghost" id="share">${WP.icon('share')} Share pool</button><a class="btn ghost" href="pools.html">More pools</a></div>
    </section>`;
    main.querySelector('#share').onclick = () => WP.copy(WP.link('pool.html#' + p.id));
  }
  function render() { stage === 'pick' ? renderPick() : stage === 'review' ? renderReview() : renderDone(); }
  // WP.refresh re-runs this page function; keep state across that by stashing on main.
  if (main._tk && main._tk.pool === p.id) { stage = main._tk.stage; confirmed = main._tk.confirmed; Object.assign(picks, main._tk.picks); }
  main._tk = { pool: p.id, get stage() { return stage; }, get confirmed() { return confirmed; }, picks };
  render();
};
// pool.html loads this file only for the builder, so it sets WP_EMBED_TICKET to skip registering the page.
if (!window.WP_EMBED_TICKET) WP.page('ticket.html', main => WP.ticketBuilder(main));
