/* Notifications */
WP.page('notifications.html', main => {
  const { q, db, esc, fmt, api } = WP;
  const me = q.me();
  if (!me) { main.innerHTML = WP.signInPrompt('see notifications'); return; }
  const list = db.notifications.filter(n => n.userId === me.id).sort((a, b) => b.at - a.at);
  const unread = list.filter(n => !n.read).length;
  main.innerHTML = `<div class="pagehead"><div><h1>Notifications</h1><p>${unread ? unread + ' unread' : 'All caught up'}. Change what you receive in <a href="profile.html#settings">settings</a>.</p></div>${unread ? '<button class="btn ghost" id="all">Mark all as read</button>' : ''}</div>
  <section class="card" style="padding-left:28px">${list.length ? `<ul class="list">${list.map(n => `<li class="${n.read ? '' : 'unread'}"><span class="grow"><a href="${esc(n.link || '#')}" data-id="${esc(n.id)}"><b>${esc(n.title)}</b></a>${n.read ? '' : '<span class="sr"> (unread)</span>'}<div class="sub">${esc(n.body)}</div><div class="fine">${fmt.stamp(n.at)}</div></span></li>`).join('')}</ul>` : '<div class="empty">No notifications yet.</div>'}</section>`;
  const all = main.querySelector('#all'); if (all) all.onclick = () => Promise.resolve(api.markRead()).then(() => WP.refresh());
  main.querySelectorAll('[data-id]').forEach(a => a.addEventListener('click', () => api.markRead(a.dataset.id)));
});
