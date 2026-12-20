/* Create a private pool for a group */
WP.page('create-pool.html', main => {
  const { q, db, esc, fmt, api } = WP, E = WPEngine, C = WP_CONFIG;
  const me = q.me(), g = q.group(WP.hash());
  if (!me) { main.innerHTML = WP.signInPrompt('create a pool'); return; }
  if (!g || g.ownerId !== me.id) { main.innerHTML = `<section class="card center gate"><h2>Only the group owner can create pools</h2><a class="btn primary" href="groups.html">Your groups</a></section>`; return; }
  const F = C.privatePoolFee, FEES = [1000, 2000, 5000, 10000, 20000, 50000].filter(v => v >= F.min && v <= F.max);
  const now = WP.now(), MIN = C.rules.minFixturesPrivatePool || C.rules.minFixturesPerPool;
  const avail = f => f.published && !f.suspended && f.status === 'scheduled' && f.kickoff - C.rules.lockLeadMinutes * 60000 > now;
  const gws = db.gameWeeks.filter(w => q.gwFixtures(w.id).some(avail)).sort((a, b) => a.number - b.number);
  const st = main._cp || (main._cp = { gw: gws[0] && gws[0].id, sel: null, fee: 2000, name: '' });
  if (!gws.length) { main.innerHTML = `<section class="card center gate"><h2>No upcoming fixtures</h2><p>An administrator needs to publish the next game week's fixtures first.</p></section>`; return; }
  const fxAll = q.gwFixtures(st.gw).filter(avail);
  if (!st.sel) st.sel = new Set(); // nothing ticked: the owner adds each match
  const members = g.members.filter(m => m.status === 'member').length;
  const render = () => {
    const chosen = fxAll.filter(f => st.sel.has(f.id));
    const cn = main.querySelector('#cpN'), ct = main.querySelector('#cpT');
    if (cn) {
      const before = cn.textContent;
      cn.textContent = chosen.length + (chosen.length < MIN ? ' / ' + MIN : '');
      ct.textContent = chosen.length < MIN ? 'ticked · ' + (MIN - chosen.length) + ' more needed' : 'matches ticked · ready';
      
      if (before !== cn.textContent) { cn.classList.remove('bump'); void cn.offsetWidth; cn.classList.add('bump'); }
    }
    const lock = chosen.length ? E.lockTime(chosen, C.rules.lockLeadMinutes) : null;
    const validFee = Number.isSafeInteger(st.fee) && st.fee >= F.min && st.fee <= F.max && st.fee % F.step === 0;
    const go = main.querySelector('#cpGo'); if (go) go.classList.toggle('dim', chosen.length < MIN || !validFee);
    const sum = main.querySelector('#feeSum');
    if (sum) {
      sum.className = 'feesum' + (validFee ? '' : ' bad');
      sum.innerHTML = validFee ? `Each player pays <b>${fmt.ugx(st.fee)}</b> · pot if all ${members} members enter <b class="gold">${fmt.ugx(st.fee * members)}</b>`
        : !Number.isSafeInteger(st.fee) || st.fee <= 0 ? 'Enter an amount in whole shillings.' : st.fee < F.min ? `The lowest entry fee is ${fmt.ugx(F.min)}.` : st.fee > F.max ? `The highest entry fee is ${fmt.ugx(F.max)}.` : `Use a multiple of ${fmt.ugx(F.step)}, such as ${fmt.ugx(Math.round(st.fee / F.step) * F.step || F.step)}.`;
      main.querySelectorAll('[data-fee]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.fee === st.fee)));
    }
    main.querySelector('#pv').innerHTML = `<h3>Preview</h3><dl class="kv"><dt>Matches</dt><dd>${chosen.length}${chosen.length < fxAll.length ? ' of ' + fxAll.length + ' available' : ' (all available)'}${chosen.length < MIN ? '<div class="form-err">Tick at least ' + MIN + ' matches (' + (MIN - chosen.length) + ' more).</div>' : ''}</dd><dt>Locks</dt><dd>${lock ? fmt.when(lock) : '–'}</dd><dt>Visible to</dt><dd>${members} group members only</dd></dl>
      <h3 style="margin-top:14px">If all ${members} members enter</h3>${validFee ? WP.breakdown({ entryFee: st.fee, rules: C.rules }, members) : '<p class="form-err">Enter a valid entry fee to see the breakdown.</p>'}`;
  };
  main.innerHTML = `
  <div class="crumbs"><a href="groups.html">Groups</a> / <a href="group.html#${esc(g.id)}">${esc(g.name)}</a> / New pool</div>
  <div class="pagehead"><div><h1>Create a private pool</h1><p>Your pool uses the same prediction, scoring, tie and lock rules as public pools, and must include at least ${MIN} matches. Tick the matches you want in it. Settings are recorded in the group activity log and can't change once the pool locks.</p></div></div>
  <div class="split"><form class="card" id="f" novalidate>
    <div class="field"><label for="pn">Pool name</label><input id="pn" maxlength="50" value="${esc(st.name || g.name.split(' ')[0] + ' · ' + q.gw(st.gw).name)}"></div>
    <div class="field"><label for="gw">Game week</label><select id="gw">${gws.map(w => `<option value="${esc(w.id)}" ${w.id === st.gw ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select></div>
    <fieldset class="field feepick"><legend>Entry fee per player</legend>
      <p class="fine" style="margin:0 0 10px">You decide how much each member pays to enter. Every entry goes into the prize pot.</p>
      <div class="chips" role="group" aria-label="Quick amounts">${FEES.map(v => `<button type="button" class="chipbtn" data-fee="${v}" aria-pressed="${v === st.fee}">${fmt.ugx(v)}</button>`).join('')}</div>
      <div class="stepper"><button type="button" class="btn ghost" data-step="-1" aria-label="Lower by ${fmt.ugx(F.step)}">−</button>
        <label class="amt"><span>UGX</span><input id="fee" inputmode="numeric" autocomplete="off" aria-describedby="feeHelp" value="${Number.isSafeInteger(st.fee) ? st.fee.toLocaleString('en-US') : ''}"></label>
        <button type="button" class="btn ghost" data-step="1" aria-label="Raise by ${fmt.ugx(F.step)}">+</button></div>
      <small id="feeHelp">Any amount from ${fmt.ugx(F.min)} to ${fmt.ugx(F.max)}, in steps of ${fmt.ugx(F.step)}.</small>
      <div class="feesum" id="feeSum" aria-live="polite"></div>
    </fieldset>
    <fieldset style="border:0;padding:0;margin:0 0 14px"><legend style="font-weight:600;margin-bottom:6px">Fixtures <button type="button" class="linkbtn fine" id="all">Select all</button> · <button type="button" class="linkbtn fine" id="none">Clear</button></legend>
      <ul class="list fxpick">${fxAll.map(f => `<li><label class="check" style="width:100%"><input type="checkbox" value="${esc(f.id)}" ${st.sel.has(f.id) ? 'checked' : ''}><span class="grow"><b>${esc(f.home)} v ${esc(f.away)}</b><div class="sub">${fmt.when(f.kickoff)}${f.league ? ' · ' + esc(f.league) : ''}</div></span></label></li>`).join('')}</ul></fieldset>
    <p class="form-err" id="err" role="alert"></p>
    <div class="dockbar"><div class="txt"><b id="cpN">0 / ${MIN}</b><span id="cpT">matches ticked</span></div><button class="btn primary" id="cpGo">Create pool ${WP.icon('arrow')}</button></div>
  </form><aside class="sticky"><section class="card" id="pv"></section></aside></div>`;
  const f = main.querySelector('#f');
  f.querySelector('#gw').onchange = e => { st.gw = e.target.value; st.sel = null; st.name = ''; WP.redraw(); };
  const feeIn = f.querySelector('#fee');
  const setFee = v => { st.fee = v; feeIn.value = Number.isSafeInteger(v) ? v.toLocaleString('en-US') : ''; render(); };
  feeIn.oninput = e => { const raw = e.target.value.replace(/[,\s]/g, ''); st.fee = raw === '' ? NaN : Number(raw); render(); };
  feeIn.onblur = () => { if (Number.isSafeInteger(st.fee)) feeIn.value = st.fee.toLocaleString('en-US'); };
  f.querySelectorAll('[data-step]').forEach(b => b.onclick = () => { const cur = Number.isSafeInteger(st.fee) ? Math.round(st.fee / F.step) * F.step : F.min; setFee(Math.min(F.max, Math.max(F.min, cur + F.step * +b.dataset.step))); });
  f.querySelector('#pn').oninput = e => { st.name = e.target.value; };
  f.querySelectorAll('[data-fee]').forEach(b => b.onclick = () => setFee(+b.dataset.fee));
  f.querySelectorAll('.list input').forEach(i => i.onchange = () => { i.checked ? st.sel.add(i.value) : st.sel.delete(i.value); render(); });
  f.querySelector('#all').onclick = () => { fxAll.forEach(x => st.sel.add(x.id)); WP.redraw(); };
  f.querySelector('#none').onclick = () => { st.sel.clear(); WP.redraw(); };
  f.onsubmit = e => {
    e.preventDefault();
    const btn = e.submitter; if (btn) btn.disabled = true;
    Promise.resolve().then(() => api.createPrivatePool(g.id, { name: f.querySelector('#pn').value, gwId: st.gw, fixtureIds: [...st.sel], entryFee: st.fee }))
      .then(p => { main._cp = null; location.href = 'pool.html#' + p.id; }, x => { if (btn) btn.disabled = false; f.querySelector('#err').textContent = x.userFacing ? x.message : 'Something went wrong.'; });
  };
  render();
});
