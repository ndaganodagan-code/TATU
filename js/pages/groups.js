/* My groups, join with code, create private group */
WP.readImage = (file, cb) => {
  if (!file) return cb('');
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { WP.toast('Use a PNG, JPEG or WebP image.', 'err'); return cb(''); }
  const r = new FileReader();
  r.onload = () => { const img = new Image(); img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 160; const s = Math.min(img.width, img.height); c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 160, 160); cb(c.toDataURL('image/jpeg', 0.85)); }; img.onerror = () => cb(''); img.src = r.result; };
  r.readAsDataURL(file);
};
WP.page('groups.html', main => {
  const { q, db, esc, fmt, api } = WP;
  const me = q.me();
  if (!me) { main.innerHTML = WP.signInPrompt('create or join a private group'); return; }
  const mine = db.groups.filter(g => g.members.some(m => m.userId === me.id && m.status !== 'removed'));
  const colors = ['#78D9BD', '#C6A0FF', '#C2EF5A', '#FFD27A', '#9CC2FF', '#FF9C95'];
  let image = '';
  main.innerHTML = `
  <div class="pagehead"><div><h1>Private groups</h1><p>Run pools with friends, family or the office. Only invited or approved members can see or enter a group's pools.</p></div></div>
  <div class="split">
    <div class="stack-gap">
      <section class="card"><h2>Your groups</h2>${mine.length ? `<ul class="list">${mine.map(g => { const m = g.members.find(x => x.userId === me.id); const n = g.members.filter(x => x.status === 'member').length; const pools = db.pools.filter(p => p.groupId === g.id && WPEngine.canEnter(q.status(p))).length; return `
        <li>${WP.groupBadge(g)}<span class="grow"><a href="group.html#${esc(g.id)}"><b>${esc(g.name)}</b></a><div class="sub">${n} members · ${pools} open pool${pools === 1 ? '' : 's'}${m.role === 'owner' ? ' · you own this group' : ''}${g.suspended ? ' · suspended' : ''}</div></span>${m.status === 'pending' ? '<span class="chip st-closing">◔ Waiting for approval</span>' : g.sample ? WP.sampleTag() : ''}</li>`; }).join('')}</ul>` : '<div class="empty">You\'re not in any groups yet.</div>'}</section>
      <section class="card" id="create"><h2>Create a private group</h2>
        <form id="cf" novalidate>
          <div class="field"><label for="gname">Group name</label><input id="gname" maxlength="40" required placeholder="e.g. Kololo Sunday League"></div>
          <div class="field"><label for="gdesc">Short description <small>(optional, 160 characters)</small></label><textarea id="gdesc" maxlength="160"></textarea></div>
          <div class="cols2">
            <div class="field"><label for="gini">Initials</label><input id="gini" maxlength="3" placeholder="KS"></div>
            <div class="field"><span style="font-weight:600;font-size:15px">Badge colour</span><div class="row" role="radiogroup" aria-label="Badge colour">${colors.map((c, i) => `<label style="display:inline-flex"><input type="radio" name="gcol" value="${c}" ${i ? '' : 'checked'} class="sr"><span class="gbadge" style="width:40px;height:40px;background:${c};border:3px solid transparent" data-sw></span><span class="sr">Colour ${i + 1}</span></label>`).join('')}</div></div>
          </div>
          <div class="field"><label for="gimg">Group image <small>(optional, replaces initials; cropped to a square)</small></label><input id="gimg" type="file" accept="image/png,image/jpeg,image/webp"></div>
          <div class="row" style="margin-bottom:14px"><span id="preview"></span><span class="fine">Badge preview</span></div>
          <label class="check"><input type="checkbox" id="gappr" checked> <span>Owner approves new members before they can see pools</span></label>
          <label class="check nextstep"><input type="checkbox" id="gnext" checked> <span>Set up the first pool now<span class="sub">Next you pick the matches and how much each member pays to enter (${fmt.ugx(WP_CONFIG.privatePoolFee.min)} to ${fmt.ugx(WP_CONFIG.privatePoolFee.max)}). You can also do this later from the group page.</span></span></label>
          <p class="form-err" id="cerr" role="alert"></p>
          <button class="btn primary">Create group</button>
        </form></section>
    </div>
    <aside class="sticky stack-gap"><section class="card" id="join"><h2>Join with a code</h2><p class="fine">Got an invite code or link from a friend? Enter the 6-character code.</p>
      <form id="jf" class="row" novalidate><input id="code" maxlength="8" placeholder="e.g. NTD4K7" autocapitalize="characters" aria-label="Invite code" style="flex:1;text-transform:uppercase;letter-spacing:.1em;font-weight:700"><button class="btn primary">Join</button></form>
      <p class="fine" style="margin-top:10px">Try the sample code <code>GLU8M2</code> to join the Gulu Weekend Crew.</p></section>
      <section class="card"><h3>Group rules</h3><ul style="padding-left:20px;margin:0" class="fine"><li>Same scoring, tie and lock rules as public pools, with at least ${WP_CONFIG.rules.minFixturesPrivatePool} matches per pool, ticked by the owner.</li><li>Owners set the entry fee, from ${fmt.ugx(WP_CONFIG.privatePoolFee.min)} to ${fmt.ugx(WP_CONFIG.privatePoolFee.max)}.</li><li>Owners can't change predictions, scores or results, and can't edit a pool once it locks.</li><li>Every settings change is kept in the group's activity log.</li></ul></section></aside>
  </div>`;
  const prev = () => { const g = { name: main.querySelector('#gname').value || 'New group', initials: (main.querySelector('#gini').value || WP.initials(main.querySelector('#gname').value || 'NG')).toUpperCase(), color: main.querySelector('[name=gcol]:checked').value, image }; main.querySelector('#preview').innerHTML = WP.groupBadge(g); main.querySelectorAll('[data-sw]').forEach(s => s.style.borderColor = s.previousElementSibling.checked ? 'var(--ink)' : 'transparent'); };
  main.querySelectorAll('#gname,#gini').forEach(i => i.addEventListener('input', prev));
  main.querySelectorAll('[name=gcol]').forEach(i => i.addEventListener('change', prev));
  main.querySelector('#gimg').onchange = e => WP.readImage(e.target.files[0], d => { image = d; prev(); });
  prev();
  main.querySelector('#cf').onsubmit = e => {
    e.preventDefault();
    const btn = e.submitter || main.querySelector('#cf button[type=submit], #cf button'); if (btn) btn.disabled = true;
    Promise.resolve().then(() => api.createGroup({ name: main.querySelector('#gname').value, description: main.querySelector('#gdesc').value, initials: main.querySelector('#gini').value, color: main.querySelector('[name=gcol]:checked').value, image, approvalRequired: main.querySelector('#gappr').checked })).then(g => { location.href = (main.querySelector('#gnext').checked ? 'create-pool.html#' : 'group.html#') + g.id; },
      x => { if (btn) btn.disabled = false; main.querySelector('#cerr').textContent = x.userFacing ? x.message : 'Something went wrong.'; });
  };
  main.querySelector('#jf').onsubmit = e => { e.preventDefault(); location.href = 'join.html#' + encodeURIComponent(main.querySelector('#code').value.trim().toUpperCase()); };
  const h = WP.hash(); if (h === 'create' || h === 'join') setTimeout(() => { const el = main.querySelector('#' + h); el.scrollIntoView(); const i = el.querySelector('input'); if (i) i.focus(); }, 50);
});
