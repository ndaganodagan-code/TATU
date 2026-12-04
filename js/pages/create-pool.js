/* Create a private pool for a group */
WP.page('create-pool.html', main => {
  const { q, db, esc, fmt, api } = WP, E = WPEngine, C = WP_CONFIG;
  const me = q.me(), g = q.group(WP.hash());
  if (!me) { main.innerHTML = WP.signInPrompt('create a pool'); return; }
  if (!g || g.ownerId !== me.id) { main.innerHTML = `<section class="card center gate"><h2>Only the group owner can create pools</h2><a class="btn primary" href="groups.html">Your groups</a></section>`; return; }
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
      main.querySelector('#cpGo').classList.toggle('dim', chosen.length < MIN);
      if (before !== cn.textContent) { cn.classList.remove('bump'); void cn.offsetWidth; cn.classList.add('bump'); }
    }
    const lock = chosen.length ? E.lockTime(chosen, C.rules.lockLeadMinutes) : null;
    const validFee = Number.isSafeInteger(st.fee) && st.fee >= C.privatePoolFee.min && st.fee <= C.privatePoolFee.max && st.fee % C.privatePoolFee.step === 0;
    main.querySelector('#pv').innerHTML = `<h3>Preview</h3><dl class="kv"><dt>Matches</dt><dd>${chosen.length}${chosen.length < fxAll.length ? ' of ' + fxAll.length + ' available' : ' (all available)'}${chosen.length < MIN ? '<div class="form-err">Tick at least ' + MIN + ' matches (' + (MIN - chosen.length) + ' more).</div>' : ''}</dd><dt>Locks</dt><dd>${lock ? fmt.when(lock) : '–'}</dd><dt>Visible to</dt><dd>${members} group members only</dd></dl>
      <h3 style="margin-top:14px">If all ${members} members enter</h3>${validFee ? WP.breakdown({ entryFee: st.fee, rules: C.rules }, members) : '<p class="form-err">Enter a valid entry fee to see the breakdown.</p>'}`;
  };
  main.innerHTML = `
  <div class="crumbs"><a href="groups.html">Groups</a> / <a href="group.html#${esc(g.id)}">${esc(g.name)}</a> / New pool</div>
  <div class="pagehead"><div><h1>Create a private pool</h1><p>Your pool uses the same prediction, scoring, tie and lock rules as public pools, and must include at least ${MIN} matches. Tick the matches you want in it. Settings are recorded in the group activity log and can't change once the pool locks.</p></div></div>
  <div class="split"><form class="card" id="f" novalidate>
    <div class="field"><label for="pn">Pool name</label><input id="pn" maxlength="50" value="${esc(st.name || g.name.split(' ')[0] + ' · ' + q.gw(st.gw).name)}"></div>
    <div class="field"><label for="gw">Game week</label><select id="gw">${gws.map(w => `<option value="${esc(w.id)}" ${w.id === st.gw ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select></div>
    <div class="field"><label for="fee">Entry fee (UGX)</label><input id="fee" inputmode="numeric" value="${st.fee}"><small>Whole shillings from ${fmt.ugx(C.privatePoolFee.min)} to ${fmt.ugx(C.privatePoolFee.max)}, in steps of ${fmt.ugx(C.privatePoolFee.step)}.</small>
      <div class="row">${[1000, 2000, 3000, 5000, 10000].map(v => `<button type="button" class="btn small ghost" data-fee="${v}">${fmt.ugx(v)}</button>`).join('')}</div></div>
    <fieldset style="border:0;padding:0;margin:0 0 14px"><legend style="font-weight:600;margin-bottom:6px">Fixtures <button type="button" class="linkbtn fine" id="all">Select all</button> · <button type="button" class="linkbtn fine" id="none">Clear</button></legend>
      <ul class="list">${fxAll.map(f => `<li><label class="check" style="width:100%"><input type="checkbox" value="${esc(f.id)}" ${st.sel.has(f.id) ? 'checked' : ''}><span class="grow"><b>${esc(f.home)} v ${esc(f.away)}</b><div class="sub">${fmt.when(f.kickoff)}${f.league ? ' · ' + esc(f.league) : ''}</div></span></label></li>`).join('')}</ul></fieldset>
    <p class="form-err" id="err" role="alert"></p>
    <div class="dockbar"><div class="txt"><b id="cpN">0 / ${MIN}</b><span id="cpT">matches ticked</span></div><button class="btn primary" id="cpGo">Create pool ${WP.icon('arrow')}</button></div>
  </form><aside class="sticky"><section class="card" id="pv"></section></aside></div>`;
  const f = main.querySelector('#f');
  f.querySelector('#gw').onchange = e => { st.gw = e.target.value; st.sel = null; st.name = ''; WP.redraw(); };
  f.querySelector('#fee').oninput = e => { st.fee = Number(e.target.value.replace(/[,\s]/g, '')); render(); };
  f.querySelector('#pn').oninput = e => { st.name = e.target.value; };
  f.querySelectorAll('[data-fee]').forEach(b => b.onclick = () => { st.fee = +b.dataset.fee; f.querySelector('#fee').value = st.fee; render(); });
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
