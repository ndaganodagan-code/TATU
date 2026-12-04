/* Invitation link landing: join.html#CODE */
WP.page('join.html', main => {
  const { q, esc, api } = WP;
  const code = WP.hash().toUpperCase(), me = q.me();
  const g = code ? api.findGroupByCode(code) : null;
  if (!g) { main.innerHTML = `<section class="card center gate"><h2>${code ? 'Invite code not found' : 'Join a private group'}</h2><p>${code ? 'The code <code>' + esc(code) + '</code> isn\'t valid. It may have been replaced by the owner.' : 'Enter the code a friend shared with you.'}</p><form id="jf" class="row center" novalidate><input id="c" maxlength="8" aria-label="Invite code" placeholder="ABC123" style="max-width:180px;text-transform:uppercase;font-weight:700;letter-spacing:.1em"><button class="btn primary">Continue</button></form></section>`;
    main.querySelector('#jf').onsubmit = e => { e.preventDefault(); location.hash = main.querySelector('#c').value.trim().toUpperCase(); }; return; }
  const m = me && g.members.find(x => x.userId === me.id);
  const n = g.members.filter(x => x.status === 'member').length;
  main.innerHTML = `<section class="card center gate">${WP.groupBadge(g, 'lg')}<h1 style="margin-top:12px">${esc(g.name)}</h1><p>${esc(g.description)}</p><p class="fine">${n} members · ${g.approvalRequired ? 'The owner approves new members' : 'Join instantly with this code'}</p>
    ${!me ? `<p>Log in or open an account to join.</p><div class="row center"><a class="btn primary" href="auth.html#signup" data-ret>Open account</a><a class="btn ghost" href="auth.html#signin" data-ret>Log in</a></div>` :
      m && m.status === 'member' ? `<a class="btn primary" href="group.html#${esc(g.id)}">Open group</a>` :
      m && m.status === 'pending' ? `<p class="chip st-closing">◔ Request sent, waiting for the owner</p>` :
      `<button class="btn primary" id="go">${g.approvalRequired ? 'Ask to join' : 'Join group'}</button>`}</section>`;
  main.querySelectorAll('[data-ret]').forEach(a => a.onclick = () => { try { sessionStorage.setItem('wp-return', 'join.html#' + g.inviteCode); } catch (e) {} });
  const go = main.querySelector('#go');
  if (go) go.onclick = () => { const r = WP.try(() => api.joinGroup(code)); if (r) { const mm = r.members.find(x => x.userId === me.id); if (mm.status === 'member') location.href = 'group.html#' + r.id; else { WP.toast('Request sent', 'ok'); WP.refresh(); } } };
});
