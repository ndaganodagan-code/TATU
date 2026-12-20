/* TATU: formatting, layout shell and shared components. */
(function () {
  const C = window.WP_CONFIG;
  const WP = (window.WP = window.WP || {});

  /* ---------- formatting ---------- */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => String(Math.abs(Math.trunc(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const dtf = o => { try { return new Intl.DateTimeFormat('en-GB', { timeZone: C.timeZone, ...o }); } catch (e) { return new Intl.DateTimeFormat('en-GB', o); } };
  const fDay = dtf({ weekday: 'short', day: 'numeric', month: 'short' });
  const fTime = dtf({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const fFull = dtf({ day: 'numeric', month: 'short', year: 'numeric' });
  const STATUS = {
    open: ['Open', '●'], closing: ['Closing soon', '◔'], closed: ['Closed', '■'], live: ['In progress', '▶'],
    review: ['Results in review', '◌'], settled: ['Settled', '✓'], refunded: ['Refunded', '↺'], suspended: ['Suspended', '⏸'],
    scheduled: ['Scheduled', '○'], final: ['Full time', '✓'], postponed: ['Postponed', '⏸'], abandoned: ['Abandoned', '✕'], cancelled: ['Cancelled', '✕'], awaiting: ['Awaiting result', '◌']
  };
  WP.fmt = {
    ugx: n => (n < 0 ? '−' : '') + 'UGX ' + num(n),
    num,
    day: ts => fDay.format(ts),
    time: ts => fTime.format(ts) + ' ' + C.tzLabel,
    when: ts => fDay.format(ts) + ', ' + fTime.format(ts) + ' ' + C.tzLabel,
    date: ts => fFull.format(ts),
    stamp: ts => fFull.format(ts) + ', ' + fTime.format(ts) + ' ' + C.tzLabel,
    countdown(ms) {
      if (ms <= 0) return 'now';
      const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
      return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + mm + 'm' : mm + 'm';
    },
    pct: bps => (bps / 100).toFixed(bps % 100 ? 2 : 0) + '%',
    statusLabel: s => (STATUS[s] || [s])[0],
    pick: p => ({ H: 'Home', D: 'Draw', A: 'Away' }[p] || '–'),
    pickLong: (p, f) => (p === 'H' ? f.home + ' win' : p === 'A' ? f.away + ' win' : p === 'D' ? 'Draw' : 'No pick')
  };
  WP.esc = esc;

  /* ---------- icons (inline, stroke) ---------- */
  const I = {
    home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    pools: '<path d="M7 4h10v3a5 5 0 0 1-10 0z"/><path d="M7 5H4c0 3 1.5 5 4 5.5M17 5h3c0 3-1.5 5-4 5.5M12 12v4M8 20h8M9 16h6v4H9z"/>',
    ticket: '<path d="M4 6h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4z"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
    groups: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c.6-3.5 3-5.5 6-5.5s5.4 2 6 5.5"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.6c2.6.2 4.4 2 5 5"/>',
    wallet: '<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 10h18M16 15h2M6 6l9-3 1 3"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4.5 4-7 8-7s7 2.5 8 7"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', cross: '<path d="M6 6l12 12M18 6L6 18"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>', share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>', minus: '<path d="M6 12h12"/>'
  };
  WP.icon = (n, cls) => '<svg class="ic ' + (cls || '') + '" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + I[n] + '</svg>';

  /* ---------- components ---------- */
  WP.chip = s => '<span class="chip st-' + esc(s) + '"><span class="chip-i" aria-hidden="true">' + (STATUS[s] || ['', '•'])[1] + '</span>' + esc(WP.fmt.statusLabel(s)) + '</span>';
  WP.sampleTag = (t) => '<span class="tag-sample" title="Sample data for the demo, not real">' + esc(t || 'Sample data') + '</span>';
  const hue = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
  WP.crest = name => '<span class="crest" style="--h:' + hue(name) + '" aria-hidden="true">' + esc(WP.initials(name)) + '</span>';
  WP.avatar = (u, size) => '<span class="avatar ' + (size || '') + '" style="--h:' + hue(u ? u.name : '?') + '" aria-hidden="true">' + esc(u ? WP.initials(u.name) : '?') + '</span>';
  WP.groupBadge = (g, size) => g.image ? '<img class="gbadge ' + (size || '') + '" src="' + esc(g.image) + '" alt="">' : '<span class="gbadge ' + (size || '') + '" style="background:' + esc(g.color) + '" aria-hidden="true">' + esc(g.initials) + '</span>';

  WP.fixtureState = f => {
    if (f.status === 'scheduled' && f.kickoff <= WP.now()) return 'awaiting';
    return f.status;
  };
  WP.scoreText = f => f.result && f.result.home != null ? f.result.home + '–' + f.result.away : f.live ? f.live.home + '–' + f.live.away : '';

  WP.breakdown = (p, entries) => {
    const E = window.WPEngine;
    const b = E.potBreakdown(p.entryFee, entries, p.rules.platformFeeBps);
    const t2 = E.splitPrize(b.prize, 2), t3 = E.splitPrize(b.prize, 3);
    return '<div class="bd" role="group" aria-label="Fee and prize breakdown">' +
      '<div class="bd-row"><span>Entry fee</span><b>' + WP.fmt.ugx(p.entryFee) + '</b></div>' +
      '<div class="bd-row"><span>Entries so far</span><b>' + WP.fmt.num(entries) + '</b></div>' +
      (b.platformFee ? '<div class="bd-row"><span>Total entry pot</span><b>' + WP.fmt.ugx(b.pot) + '</b></div><div class="bd-row minus"><span>Platform fee (' + WP.fmt.pct(b.feeBps) + ' of pot)</span><b>' + WP.fmt.ugx(-b.platformFee) + '</b></div>' : '') +
      '<div class="bd-row total"><span>Prize pot (every entry goes in)</span><b>' + WP.fmt.ugx(b.prize) + '</b></div>' +
      '<div class="bd-split"><span>If 1 winner</span><b>' + WP.fmt.ugx(b.prize) + '</b><span>If 2 tie</span><b>' + WP.fmt.ugx(t2.share) + ' each</b><span>If 3 tie</span><b>' + WP.fmt.ugx(t3.share) + ' each</b></div>' +
      '<p class="fine">The prize grows with every entry and is fixed when the pool locks. Winnings go to your balance in full. See the <a href="help.html#rules">rules</a> for withdrawals, taxes and deductions. Indivisible shillings from a tie split go to the platform rounding account and are shown on the results page. <strong>Demo only — no real money or payable prizes.</strong></p></div>';
  };

  WP.poolCard = (p) => {
    const q = WP.q, st = q.status(p), fx = q.poolFixtures(p), n = q.poolTickets(p).length;
    const b = window.WPEngine.potBreakdown(p.entryFee, n, p.rules.platformFeeBps);
    const me = q.me(), mine = me && q.myTicket(p, me.id);
    const g = p.groupId && q.group(p.groupId);
    const left = p.lockAt - WP.now();
    return '<a class="pcard is-' + st + '" href="pool.html#' + esc(p.id) + '">' +
      '<div class="pc-top">' + WP.chip(st) + (p.type === 'private' ? '<span class="tag-priv">' + WP.icon('lock') + 'Private' + (g ? ' · ' + esc(g.name) : '') + '</span>' : '') + (mine ? '<span class="tag-in">' + WP.icon('check') + 'Entered</span>' : '') + '</div>' +
      '<div class="pc-fee"><small>' + (p.type === 'private' ? esc(p.name) : esc((q.gw(p.gwId) || {}).name || 'Entry')) + '</small><strong>' + WP.fmt.ugx(p.entryFee) + '</strong></div>' +
      (p.subsetLabel ? '<div class="pc-subset">' + esc(p.subsetLabel) + '</div>' : '') +
      '<dl class="pc-stats"><div><dt>Prize pot</dt><dd class="gold">' + WP.fmt.ugx(b.prize) + '</dd></div><div><dt>Entries</dt><dd>' + n + '</dd></div><div><dt>Matches</dt><dd>' + fx.length + '</dd></div></dl>' +
      '<div class="pc-foot">' + WP.icon('clock') + (left > 0 ? 'Locks ' + WP.fmt.when(p.lockAt) + ' · in ' + WP.fmt.countdown(left) : 'Locked ' + WP.fmt.when(p.lockAt)) + '</div></a>';
  };

  WP.fixtureRow = (f, extra) => {
    const st = WP.fixtureState(f), sc = WP.scoreText(f);
    return '<li class="fx"><div class="fx-when"><b>' + WP.fmt.day(f.kickoff) + '</b><span>' + WP.fmt.time(f.kickoff) + '</span></div>' +
      '<div class="fx-teams"><span class="t">' + WP.crest(f.home) + esc(f.home) + '</span><span class="v">' + (sc ? '<b class="score">' + esc(sc) + '</b>' : 'v') + '</span><span class="t">' + WP.crest(f.away) + esc(f.away) + '</span></div>' +
      '<div class="fx-meta">' + (f.league ? '<span class="lg">' + esc(f.league) + '</span>' : '') + WP.chip(st) + (f.live && st === 'live' && f.live.minute != null ? '<span class="minute">' + f.live.minute + '′' + (f.sample ? ' (sample)' : '') + '</span>' : '') + (f.venue ? '<span class="venue">' + esc(f.venue) + '</span>' : '') + (f.statusNote ? '<span class="venue">' + esc(f.statusNote) + '</span>' : '') + (extra || '') + '</div></li>';
  };

  /* ---------- feedback ---------- */
  WP.toast = (msg, kind) => {
    let host = document.getElementById('toasts');
    if (!host) { host = document.createElement('div'); host.id = 'toasts'; host.setAttribute('role', 'status'); host.setAttribute('aria-live', 'polite'); document.body.appendChild(host); }
    const t = document.createElement('div'); t.className = 'toast ' + (kind || ''); t.textContent = msg; host.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, 4000);
  };
  // Like WP.try, for actions that may go to the server: always returns a promise (undefined on failure).
  WP.run = (fn, ok) => Promise.resolve().then(fn).then(r => { if (ok) WP.toast(ok, 'ok'); return r; }, e => { WP.toast(e && e.userFacing ? e.message : 'Something went wrong. Please try again.', 'err'); console.error(e); return undefined; });
  WP.try = (fn, ok) => { try { const r = fn(); if (ok) WP.toast(ok, 'ok'); return r; } catch (e) { WP.toast(e.userFacing ? e.message : 'Something went wrong: ' + e.message, 'err'); console.error(e); return undefined; } };
  WP.dialog = (html, onMount) => {
    const d = document.createElement('dialog'); d.className = 'dlg'; d.innerHTML = '<form method="dialog" class="dlg-x"><button class="iconbtn" aria-label="Close">' + WP.icon('cross') + '</button></form>' + html;
    document.body.appendChild(d); d.addEventListener('close', () => d.remove());
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
    if (onMount) onMount(d); return d;
  };
  WP.confirm = (title, body, okLabel, onOk) => WP.dialog('<h2>' + esc(title) + '</h2><div class="dlg-body">' + body + '</div><div class="row end"><button class="btn ghost" data-x>Cancel</button><button class="btn primary" data-ok>' + esc(okLabel) + '</button></div>', d => {
    d.querySelector('[data-x]').onclick = () => d.close();
    d.querySelector('[data-ok]').onclick = () => { d.close(); onOk(); };
  });
  WP.copy = (text, btn) => {
    const done = () => WP.toast('Copied to clipboard', 'ok');
    const fallback = () => { const i = document.createElement('textarea'); i.value = text; document.body.appendChild(i); i.select(); try { document.execCommand('copy'); done(); } catch (e) { WP.toast('Copy failed. Select the text and copy it.', 'err'); } i.remove(); };
    try { navigator.clipboard.writeText(text).then(done, fallback); } catch (e) { fallback(); }
  };
  WP.link = path => { try { return new URL(path, location.href).href; } catch (e) { return path; } };
  WP.signInPrompt = (what) => '<section class="card center gate">' + WP.icon('user', 'big') + '<h2>Log in to ' + esc(what) + '</h2><p>Log in with your phone number and password. No real money is involved.</p><div class="row center"><a class="btn primary" href="auth.html#signin">Log in</a><a class="btn ghost" href="auth.html#signup">Open account</a></div></section>';

  /* ---------- shell ---------- */
  const NAV = [['index.html', 'Home', 'home'], ['pools.html', 'Pools', 'pools'], ['tickets.html', 'My tickets', 'ticket'], ['groups.html', 'Groups', 'groups'], ['wallet.html', 'Wallet', 'wallet']];
  function shell(active) {
    const me = WP.q.me(), unread = me ? WP.db.notifications.filter(n => n.userId === me.id && !n.read).length : 0;
    const bal = me ? WP.api.balance(me.id) : 0;
    const off = WP.db.clockOffset;
    const header = document.createElement('div');
    header.innerHTML =
      '<a class="skip" href="#main">Skip to content</a>' +
      (WP.db.live ? '<div class="ribbon" role="note"><strong>Play money</strong><span>Simulated UGX only · No real money or payable prizes' + (WP.db.feed ? '<span class="rb-x"> · Fixtures and scores from ' + esc(WP.db.feed.provider) + '</span>' : '') + '</span></div>' :
      '<div class="ribbon" role="note"><strong>Demo mode</strong><span>Simulated UGX only · No real money or payable prizes<span class="rb-x"> · ' + (WP.db.feed ? 'Fixtures and scores from ' + esc(WP.db.feed.provider) + ' · Sample players' : 'Sample fixtures and players') + '</span></span>' + (off ? '<span class="clock">Demo clock +' + Math.round(off / 3600e3) + 'h</span>' : '') + '</div>') +
      '<header class="top"><div class="top-in">' +
      '<a class="brand" href="index.html"><img src="' + esc(C.brand.logoMark) + '" alt="" width="36" height="36"><span>' + esc(C.brand.name) + '</span></a>' +
      '<nav class="mainnav" aria-label="Main">' + NAV.map(n => '<a href="' + n[0] + '"' + (active === n[0] ? ' aria-current="page"' : '') + '>' + n[1] + '</a>').join('') + (me && me.role === 'admin' ? '<a href="admin.html"' + (active === 'admin.html' ? ' aria-current="page"' : '') + '>Admin</a>' : '') + '</nav>' +
      '<div class="top-r">' + (me ? '<a class="bal" href="wallet.html" title="Simulated balance"><small>Balance</small>' + WP.fmt.ugx(bal) + '</a>' +
        '<a class="iconbtn bell" href="notifications.html" aria-label="Notifications' + (unread ? ', ' + unread + ' unread' : '') + '">' + WP.icon('bell') + (unread ? '<span class="dot">' + unread + '</span>' : '') + '</a>' +
        '<a class="me" href="profile.html" aria-label="Your profile">' + WP.avatar(me) + '</a>'
        : '<a class="btn small ghost-l" href="auth.html#signin">Log in</a><a class="btn small primary" href="auth.html#signup">Open account</a>') + '</div></div></header>';
    [...header.children].forEach(n => n.dataset.shell = '1');
    document.body.prepend(...header.childNodes);
    const foot = document.createElement('div');
    foot.innerHTML = '<footer class="foot"><div class="foot-in"><div><a class="brand" href="index.html"><img src="' + esc(C.brand.logoMark) + '" alt="" width="30" height="30"><span>' + esc(C.brand.name) + '</span></a><p>' + esc(C.brand.tagline) + '</p><p class="fine">' + (WP.db.live ? 'Play-money football predictions. TATU is not licensed to take bets or real-money entries and does not claim to be. All balances, entries and prizes are simulated. Fixtures and scores from ' + esc((WP.db.feed || {}).provider || 'our data provider') + '.' : 'A demonstration product. It is not licensed to take bets or real-money entries and does not claim to be. All balances, entries and prizes are simulated. Fixtures, clubs and players shown are sample data.') + '</p></div>' +
      '<nav aria-label="Footer"><a href="help.html#how">How it works</a><a href="help.html#rules">Rules</a><a href="help.html#fees">Prizes and withdrawals</a><a href="help.html#responsible">Responsible play</a><a href="help.html#privacy">Privacy</a><a href="help.html#demo">' + (WP.db.live ? 'Play money and compliance' : 'Demo and compliance') + '</a><a href="mailto:' + esc(C.brand.supportEmail) + '">Contact: ' + esc(C.brand.supportEmail) + '</a>' + (WP.db.live ? '' : '<a href="admin.html">Admin</a><button class="linkbtn" id="resetDemo">Reset demo data</button>') + '</nav></div></footer>' +
      '<nav class="tabbar" aria-label="Quick">' + NAV.map(n => '<a href="' + n[0] + '"' + (active === n[0] ? ' aria-current="page"' : '') + '>' + WP.icon(n[2]) + '<span>' + (n[1] === 'My tickets' ? 'Tickets' : n[1]) + '</span></a>').join('') + '</nav>';
    [...foot.children].forEach(n => n.dataset.shell = '1');
    document.body.append(...foot.childNodes);
    const rd = document.getElementById('resetDemo'); if (rd) rd.onclick = () => WP.confirm('Reset demo data?', '<p>This clears every demo account, ticket, group and transaction in this browser and reloads the sample data.</p>', 'Reset', () => { WP.api.resetDemo(); location.href = 'index.html'; });
  }

  /* ---------- page bootstrap ---------- */
  // Motion helpers: stagger order for entrance animations, and numbers that count up on first view.
  const calm = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let entered = false;
  WP.motion = root => {
    const groups = ['.card, .pcard, .stat, .how > div', '.stub-row', '.tk-row', '.fx'];
    groups.forEach(sel => root.querySelectorAll(sel).forEach((el, i) => el.style.setProperty('--i', Math.min(i, 14))));
    if (entered) return;
    entered = true;
    document.body.classList.add('enter');
    setTimeout(() => document.body.classList.remove('enter'), 2200);
    if (calm()) return;
    root.querySelectorAll('[data-count]').forEach(el => {
      const to = +el.dataset.count, fmt = el.dataset.fmt === 'ugx' ? WP.fmt.ugx : WP.fmt.num, t0 = performance.now(), dur = 900;
      if (!Number.isFinite(to) || to <= 0) return;
      const step = t => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(Math.round(to * e)); if (k < 1) requestAnimationFrame(step); };
      el.textContent = fmt(0); requestAnimationFrame(step);
    });
  };
  WP.page = function (file, render) {
    const run = () => {
      WP.boot();
      shell(file);
      const main = document.getElementById('main');
      const draw = () => { try {
        // Live site: wait for the first load from the server before drawing a page.
        if (WP.db.live && !WP.db.loadedAt) { main.innerHTML = WP.db.loadError ? '<section class="card center gate"><h2>Can\'t reach TATU</h2><p class="muted">Check your connection and try again.</p><button class="btn primary" onclick="location.reload()">Try again</button></section>' : '<section class="card center gate loading"><h2>Loading…</h2><p class="muted">Getting the latest pools and matches.</p></section>'; return; }
        render(main); WP.motion(main); } catch (e) { console.error(e); main.innerHTML = '<section class="card"><h2>Something went wrong</h2><p>' + esc(e.message) + '</p></section>'; } };
      WP.redraw = draw; draw();
      // Real fixtures: load data/fixtures.json written by server/sync.mjs (absent in the demo preview).
      const feed = () => { try { fetch('data/fixtures.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => { if (j && WP.api.mergeFeed(j)) WP.refresh(); }).catch(() => {}); } catch (e) {} };
      feed(); setInterval(feed, 60000);
      new MutationObserver(label).observe(document.body, { childList: true, subtree: true }); label();
      WP.refresh = () => { document.querySelectorAll('[data-shell]').forEach(n => n.remove()); shell(file); draw(); };
      window.addEventListener('hashchange', () => { draw(); window.scrollTo(0, 0); });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
  };
  function label() {
    for (const c of document.querySelectorAll('.stack td:not([data-l])')) { let i = 0, p = c; while ((p = p.previousElementSibling)) i += p.colSpan; const h = c.closest('table').rows[0].cells[i]; c.dataset.l = h ? h.textContent : ''; }
  }
  WP.hash = () => decodeURIComponent((location.hash || '').slice(1));
})();
