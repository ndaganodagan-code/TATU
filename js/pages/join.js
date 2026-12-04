/* Invitation link landing: join.html#CODE */
WP.page('join.html', main => {
  const { q, esc, api } = WP;
  const code = WP.hash().toUpperCase().replace(/[^A-Z0-9]/g, ''), me = q.me();
  const ask = () => {
    main.innerHTML = `<section class="card center gate"><h2>${code ? 'Invite code not found' : 'Join a private group'}</h2><p>${code ? 'The code <code>' + esc(code) + '</code> isn\'t valid. It may have been replaced by the owner.' : 'Enter the code a friend shared with you.'}</p><form id="jf" class="row center" novalidate><input id="c" maxlength="8" aria-label="Invite code" placeholder="ABC123" style="max-width:180px;text-transform:uppercase;font-weight:700;letter-spacing:.1em"><button class="btn primary">Continue</button></form></section>`;
    main.querySelector('#jf').onsubmit = e => { e.preventDefault(); location.hash = main.querySelector('#c').value.trim().toUpperCase(); };
  };
  // g: { id, name, description, color, initials, image, approvalRequired, members (count), myStatus }
  const show = g => {
    main.innerHTML = `<section class="card center gate">${WP.groupBadge(g, 'lg')}<h1 style="margin-top:12px">${esc(g.name)}</h1><p>${esc(g.description || '')}</p><p class="fine">${g.members} member${g.members === 1 ? '' : 's'} · ${g.approvalRequired ? 'The owner approves new members' : 'Join instantly with this code'}</p>
      ${!me ? `<p>Log in or open an account to join.</p><div class="row center"><a class="btn primary" href="auth.html#signup" data-ret>Open account</a><a class="btn ghost" href="auth.html#signin" data-ret>Log in</a></div>` :
        g.myStatus === 'member' ? `<a class="btn primary" href="group.html#${esc(g.id)}">Open group</a>` :
        g.myStatus === 'pending' ? `<p class="chip st-closing">◔ Request sent, waiting for the owner</p>` :
        g.myStatus === 'removed' ? `<p class="fine">The owner removed you from this group.</p>` :
        `<button class="btn primary" id="go">${g.approvalRequired ? 'Ask to join' : 'Join group'}</button>`}</section>`;
    main.querySelectorAll('[data-ret]').forEach(a => a.onclick = () => { try { sessionStorage.setItem('wp-return', 'join.html#' + code); } catch (e) {} });
    const go = main.querySelector('#go');
    if (go) go.onclick = () => {
      go.disabled = true;
      WP.run(() => api.joinGroup(code)).then(r => {
        if (!r) { go.disabled = false; return; }
        const status = r.status || ((r.members || []).find(x => x.userId === me.id) || {}).status;
        if (status === 'member') location.href = 'group.html#' + r.id;
        else { WP.toast('Request sent. The owner will approve you.', 'ok'); show({ ...g, myStatus: 'pending' }); }
      });
    };
  };
  if (!code) return ask();
  const local = api.findGroupByCode(code);
  if (local) {
    const m = me && local.members.find(x => x.userId === me.id);
    return show({ ...local, members: local.members.filter(x => x.status === 'member').length, myStatus: m ? m.status : null });
  }
  if (!WP.db.live) return ask();
  // Live site: look the code up on the server (works before logging in too).
  if (main._join === code && main._joinGroup !== undefined) return main._joinGroup ? show(main._joinGroup) : ask();
  main.innerHTML = '<section class="card center gate"><h2>Checking invite…</h2></section>';
  main._join = code; main._joinGroup = undefined;
  WP.backend.call('GET', '/api/groups/preview?code=' + encodeURIComponent(code)).then(r => {
    const g = r && r.group;
    main._joinGroup = g ? { id: g.id, name: g.name, description: g.description, color: g.color || '#78D9BD', initials: WP.initials(g.name), image: '', approvalRequired: !!g.approval_required, members: +g.members || 0, myStatus: g.my_status || null } : null;
    if (main._join === code) main._joinGroup ? show(main._joinGroup) : ask();
  }, () => { main._joinGroup = null; ask(); });
});
