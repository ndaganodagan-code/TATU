/* Public pool list (plus private pools the user can see) */
WP.page('pools.html', main => {
  const { q, db, esc } = WP, E = WPEngine;
  const me = q.me();
  const tab = ['open', 'live', 'settled', 'private'].includes(WP.hash()) ? WP.hash() : 'open';
  let gwSel = main.dataset.gw || 'all';
  const visible = db.pools.filter(p => q.canSeePool(p, me) && (me && me.role === 'admin' ? true : !p.suspended || q.myTicket(p, me && me.id)));
  const groups = {
    open: p => p.type === 'public' && E.canEnter(q.status(p)),
    live: p => p.type === 'public' && ['closed', 'live', 'review', 'suspended'].includes(q.status(p)),
    settled: p => p.type === 'public' && ['settled', 'refunded'].includes(q.status(p)),
    private: p => p.type === 'private'
  };
  const render = () => {
    const list = visible.filter(groups[tab]).filter(p => gwSel === 'all' || p.gwId === gwSel).sort((a, b) => (tab === 'settled' ? b.lockAt - a.lockAt : a.lockAt - b.lockAt) || a.entryFee - b.entryFee);
    const gws = db.gameWeeks.slice().sort((a, b) => b.number - a.number);
    main.innerHTML = `
    <div class="pagehead"><div><h1>Pools</h1><p>Each entry level is its own pool with its own pot. Fees, entries and the current prize are shown on every ticket.</p></div>
      <div class="field" style="margin:0;min-width:200px"><label for="gw">Game week</label><select id="gw"><option value="all">All game weeks</option>${gws.map(g => `<option value="${esc(g.id)}" ${gwSel === g.id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select></div></div>
    <div class="seg" role="tablist" aria-label="Pool status">${[['open', 'Open now'], ['live', 'Locked and in progress'], ['settled', 'Settled'], ['private', 'My groups']].map(([k, l]) => `<a role="tab" href="#${k}" aria-selected="${tab === k}">${l} <span class="muted">${visible.filter(groups[k]).length}</span></a>`).join('')}</div>
    <div class="demo-note" style="margin:16px 0">${WP.icon('info')}<span><strong>Demo only — no real money or payable prizes.</strong> Entry fees come out of your simulated balance.</span></div>
    ${tab === 'private' && !me ? WP.signInPrompt('see your group pools') :
      list.length ? `<div class="grid">${list.map(WP.poolCard).join('')}</div>` :
      `<div class="empty">${tab === 'private' ? 'No private pools yet. <a href="groups.html">Create or join a group</a> to play with friends.' : 'Nothing here for this game week.'}</div>`}`;
    main.querySelector('#gw').onchange = e => { gwSel = main.dataset.gw = e.target.value; render(); };
  };
  render();
});
