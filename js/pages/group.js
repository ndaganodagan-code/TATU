/* Group page, member list, invite, settings, activity log */
WP.page('group.html', main => {
  const { q, db, esc, fmt, api } = WP, E = WPEngine;
  const me = q.me(), g = q.group(WP.hash());
  if (!me) { main.innerHTML = WP.signInPrompt('see this group'); return; }
  const m = g && g.members.find(x => x.userId === me.id);
  const isAdmin = me.role === 'admin';
  if (!g || (!m && !isAdmin) || (m && m.status === 'removed')) { main.innerHTML = `<section class="card center gate">${WP.icon('lock', 'big')}<h2>Private group</h2><p>Only invited or approved members can see this group. Ask the owner for an invite code.</p><a class="btn primary" href="groups.html#join">Join with a code</a></section>`; return; }
  if (m && m.status === 'pending') { main.innerHTML = `<section class="card center gate">${WP.groupBadge(g, 'lg')}<h2>${esc(g.name)}</h2><p>Your request to join is waiting for the owner. You'll get a notification when it's approved.</p><a class="btn ghost" href="groups.html">Back to groups</a></section>`; return; }
  const owner = g.ownerId === me.id;
  const members = g.members.filter(x => x.status === 'member'), pending = g.members.filter(x => x.status === 'pending');
  const pools = db.pools.filter(p => p.groupId === g.id).sort((a, b) => b.lockAt - a.lockAt);
  const link = WP.link('join.html#' + g.inviteCode);
  main.innerHTML = `
  <div class="crumbs"><a href="groups.html">Groups</a> / ${esc(g.name)}</div>
  ${g.suspended ? `<p class="demo-note">${WP.icon('info')}<span><strong>This group is suspended</strong> by an administrator after a review. Its pools can't be entered.</span></p><br>` : ''}
  <div class="pagehead"><div class="row" style="gap:16px;align-items:center">${WP.groupBadge(g, 'lg')}<div><h1 style="margin:0">${esc(g.name)}</h1><p>${esc(g.description || 'No description yet.')}</p><p class="fine" style="margin:4px 0 0">${members.length} member${members.length === 1 ? '' : 's'} · owner ${esc((q.user(g.ownerId) || {}).name || '')} ${g.sample ? WP.sampleTag() : ''}</p></div></div>
    ${owner && !g.suspended ? `<a class="btn primary" href="create-pool.html#${esc(g.id)}">${WP.icon('plus')} Create pool</a>` : ''}</div>
  <div class="split">
    <div class="stack-gap">
      <section class="card"><h2>Group pools</h2>${pools.length ? `<div class="grid">${pools.map(WP.poolCard).join('')}</div>` : (owner ? `<div class="empty"><p style="margin:0 0 12px">No pools yet. Create one to pick the matches and set how much each member pays to enter.</p><a class="btn primary" href="create-pool.html#${esc(g.id)}">${WP.icon('plus')} Create the first pool</a></div>` : `<div class="empty">No pools yet. The owner hasn't created one.</div>`)}</section>
      <section class="card"><div class="row between"><h2 style="margin:0">Members</h2><span class="muted">${members.length}</span></div>
        ${owner && pending.length ? `<h3 style="margin-top:14px">Waiting for approval</h3><ul class="list">${pending.map(x => { const u = q.user(x.userId); return `<li>${WP.avatar(u)}<span class="grow"><b>${esc(u.name)}</b><div class="sub">${x.joinedAt ? 'asked ' + fmt.when(x.joinedAt) : 'waiting for you'}</div></span><button class="btn small primary" data-act="approve" data-u="${esc(u.id)}">Approve</button><button class="btn small ghost" data-act="decline" data-u="${esc(u.id)}">Decline</button></li>`; }).join('')}</ul>` : ''}
        <ul class="list">${members.map(x => { const u = q.user(x.userId); return `<li>${WP.avatar(u)}<span class="grow"><b>${esc(u.id === me.id ? u.name + ' (you)' : u.name)}</b><div class="sub">${x.role === 'owner' ? 'Owner' : 'Member'} ${x.joinedAt ? ' · joined ' + fmt.date(x.joinedAt) : ''}</div></span>${owner && x.role !== 'owner' ? `<button class="btn small ghost" data-act="remove" data-u="${esc(u.id)}" aria-label="Remove ${esc(u.name)}">Remove</button>` : ''}</li>`; }).join('')}</ul></section>
      ${g.server ? '' : `<section class="card"><h2>Activity log</h2><p class="fine">A permanent record of group and pool settings changes.</p><ul class="list">${g.log.slice().reverse().map(l => `<li><span class="grow">${esc(l.action)}<div class="sub">${fmt.stamp(l.at)} · ${esc((q.user(l.by) || {}).name || 'system')}</div></span></li>`).join('')}</ul></section>`}
    </div>
    <aside class="sticky stack-gap">
      ${!g.suspended ? `<section class="card"><h2>Invite friends</h2><p class="fine">Anyone with this code ${g.approvalRequired ? 'can ask to join; you approve them first' : 'joins straight away'}.</p>
        <div style="font:900 34px var(--head);letter-spacing:.12em;text-align:center;padding:12px;border:2px dashed var(--line);border-radius:14px;margin-bottom:10px">${esc(g.inviteCode)}</div>
        <div class="row"><button class="btn ghost small" id="cc">Copy code</button><button class="btn ghost small" id="cl">${WP.icon('share')} Copy invite link</button>${owner ? '<button class="btn ghost small" id="rg">New code</button>' : ''}</div>
        <p class="fine" style="margin-top:8px;overflow-wrap:anywhere">${esc(link)}</p></section>` : ''}
      ${owner ? `<section class="card"><h2>Group settings</h2><form id="sf" novalidate>
        <div class="field"><label for="sn">Name</label><input id="sn" value="${esc(g.name)}" maxlength="40"></div>
        <div class="field"><label for="sd">Description</label><textarea id="sd" maxlength="160">${esc(g.description)}</textarea></div>
        ${g.server ? '' : `<div class="field"><label for="si">Initials</label><input id="si" value="${esc(g.initials)}" maxlength="3"></div>`}
        <label class="check"><input type="checkbox" id="sa" ${g.approvalRequired ? 'checked' : ''}> <span>Approve new members</span></label><br>
        <button class="btn primary">Save settings</button></form></section>` : `<section class="card"><h3>Something wrong?</h3><p class="fine">Report this group if it breaks the rules. An administrator will review it.</p><button class="btn danger small" id="rep">Report group</button></section>`}
    </aside>
  </div>`;
  const on = (sel, fn) => { const el = main.querySelector(sel); if (el) el.onclick = fn; };
  on('#cc', () => WP.copy(g.inviteCode)); on('#cl', () => WP.copy(link));
  on('#rg', () => WP.confirm('Replace invite code?', '<p>The old code and links stop working. People already in the group stay in.</p>', 'Replace code', () => { WP.run(() => api.regenerateInvite(g.id), 'New invite code created').then(() => WP.refresh()); }));
  main.querySelectorAll('[data-act]').forEach(b => b.onclick = () => { b.disabled = true; WP.run(() => api.setMember(g.id, b.dataset.u, b.dataset.act), 'Done').then(() => WP.refresh()); });
  const sf = main.querySelector('#sf'); if (sf) sf.onsubmit = e => { e.preventDefault(); WP.run(() => api.updateGroup(g.id, Object.assign({ name: sf.querySelector('#sn').value, description: sf.querySelector('#sd').value, approvalRequired: sf.querySelector('#sa').checked }, sf.querySelector('#si') ? { initials: sf.querySelector('#si').value } : {})), 'Settings saved').then(() => WP.refresh()); };
  on('#rep', () => WP.dialog(`<h2>Report ${esc(g.name)}</h2><form id="rf"><div class="field"><label for="rr">What's the problem?</label><textarea id="rr" maxlength="300" required></textarea></div><p class="form-err" id="re"></p><button class="btn primary">Send report</button></form>`, d => {
    d.querySelector('#rf').onsubmit = e => { e.preventDefault(); Promise.resolve().then(() => api.reportGroup(g.id, d.querySelector('#rr').value)).then(() => { d.close(); WP.toast('Report sent to the admin team', 'ok'); }, x => { d.querySelector('#re').textContent = x.message; }); };
  }));
});
