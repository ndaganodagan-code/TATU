/* Profile and account settings */
WP.page('profile.html', main => {
  const { q, db, esc, fmt, api } = WP, C = WP_CONFIG;
  const me = q.me();
  if (!me) { main.innerHTML = WP.signInPrompt('see your profile'); return; }
  const tickets = db.tickets.filter(t => t.userId === me.id);
  const wins = db.pools.filter(p => p.settlement && p.settlement.winners && p.settlement.winners.some(w => w.userId === me.id)).length;
  const onBreak = me.prefs.breakUntil > WP.now();
  const masked = me.contact.includes('@') ? me.contact.replace(/^(.).*(@.*)$/, '$1•••$2') : me.contact.replace(/(\+256\d{2})\d{4}(\d{3})/, '$1 ••••$2');
  main.innerHTML = `
  <div class="pagehead"><div class="row" style="gap:16px">${WP.avatar(me, 'lg')}<div><h1 style="margin:0">${esc(me.name)}</h1><p>@${esc(me.handle)} · ${esc(masked)} · member since ${fmt.date(me.createdAt)} ${me.sample ? WP.sampleTag('Sample account') : ''}${me.role === 'admin' ? ' · <b>Administrator</b>' : ''}</p></div></div>
    <button class="btn ghost" id="out">Log out</button></div>
  <div class="stats" style="margin-bottom:16px"><div class="stat"><small>Tickets</small><b>${tickets.length}</b></div><div class="stat"><small>Pools won or shared</small><b>${wins}</b></div><div class="stat"><small>Simulated balance</small><b>${fmt.ugx(api.balance(me.id))}</b></div></div>
  <div class="split">
    <div class="stack-gap">
      <form class="card" id="pf" novalidate><h2>Profile</h2>
        <div class="cols2"><div class="field"><label for="n">Full name</label><input id="n" value="${esc(me.name)}" maxlength="60"></div>
        <div class="field"><label for="h">Username</label><input id="h" value="${esc(me.handle)}" maxlength="20" ${me.server ? 'readonly' : ''}></div></div>
        <div class="cols2"><div class="field"><label for="c">Phone number</label><input id="c" value="${esc(me.contact)}" readonly><small>You log in with this number. Contact support to change it.</small></div>
        <div class="field"><label for="d">District</label><input id="d" value="${esc(me.district || '')}" maxlength="60"></div></div>
        <p class="form-err" id="pe" role="alert"></p><button class="btn primary">Save profile</button></form>
      <form class="card" id="settings" novalidate><h2>Notifications</h2>
        <label class="check"><input type="checkbox" id="nr" ${me.prefs.notifyResults ? 'checked' : ''}> <span>Results and payouts for my tickets</span></label><br>
        <label class="check"><input type="checkbox" id="nc" ${me.prefs.notifyClosing ? 'checked' : ''}> <span>Reminders when a pool I follow is closing soon</span></label><br>
        <h2 style="margin-top:12px">Weekly entry limit</h2><div class="field"><label for="wl">Most I can spend on entries in 7 days (UGX, 0 = no limit)</label><input id="wl" inputmode="numeric" value="${me.prefs.weeklyLimit}"></div>
        <button class="btn primary">Save settings</button></form>
    </div>
    <aside class="sticky stack-gap">
      <section class="card" id="break"><h2>${WP.icon('shield')} Take a break</h2>${onBreak ? `<p>You're on a break until <b>${fmt.when(me.prefs.breakUntil)}</b>. You can't enter pools until then.</p>` : `<p class="fine">Pause all entries for a while. You can still view your tickets.</p><div class="row">${[1, 7, 30].map(d => `<button class="btn ghost small" data-brk="${d}">${d} day${d > 1 ? 's' : ''}</button>`).join('')}</div>`}
        <p class="fine" style="margin-top:10px"><a href="help.html#responsible">Responsible play</a></p></section>
      ${me.server ? '' : `<section class="card"><h3>Demo helpers</h3><p class="fine">Switch between sample accounts to see each side of the product.</p><div class="row">${db.users.filter(u => u.handle === 'demoplayer' || u.handle === 'sampleadmin').map(u => `<button class="btn ghost small" data-as="${esc(u.id)}" ${u.id === me.id ? 'disabled' : ''}>${esc(u.name)}</button>`).join('')}</div></section>`}
      <section class="card"><h3>Your data</h3><p class="fine">${me.server ? 'Your account details are stored on the TATU server.' : 'In this demo your data stays in this browser.'} See the <a href="help.html#privacy">privacy notice</a> for how the production service handles personal data.</p></section>
    </aside>
  </div>`;
  main.querySelector('#out').onclick = async () => { await WP.backend.logout(); location.href = 'index.html'; };
  main.querySelector('#pf').onsubmit = async e => {
    e.preventDefault();
    const name = main.querySelector('#n').value, district = main.querySelector('#d').value;
    try {
      if (me.server && WP.backend.enabled) { await WP.backend.call('PATCH', '/api/me', { full_name: name, district }); await WP.backend.sync(false); }
      else { me.district = district.trim(); api.updateProfile({ name, handle: main.querySelector('#h').value }); }
      WP.toast('Profile saved', 'ok'); WP.refresh();
    } catch (x) { main.querySelector('#pe').textContent = x.message; }
  };
  main.querySelector('#settings').onsubmit = e => { e.preventDefault(); WP.run(() => api.updateProfile({ prefs: { notifyResults: main.querySelector('#nr').checked, notifyClosing: main.querySelector('#nc').checked, weeklyLimit: main.querySelector('#wl').value.replace(/[,\s]/g, '') } }), 'Settings saved'); };
  main.querySelectorAll('[data-brk]').forEach(b => b.onclick = () => WP.confirm('Take a ' + b.dataset.brk + '-day break?', '<p>You won\'t be able to enter any pool until the break ends. This can\'t be undone early.</p>', 'Start break', () => WP.run(() => api.takeBreak(+b.dataset.brk), 'Break started').then(() => WP.refresh())));
  main.querySelectorAll('[data-as]').forEach(b => b.onclick = () => { api.signInAs(b.dataset.as); WP.refresh(); });
});
