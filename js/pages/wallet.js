/* Simulated wallet and transaction ledger */
WP.page('wallet.html', main => {
  const { q, db, esc, fmt, api } = WP, C = WP_CONFIG;
  const me = q.me();
  if (!me) { main.innerHTML = WP.signInPrompt('see your demo wallet'); return; }
  if (WP.db.live && WP.db.wallet && WP.db.wallet.realMoney) return realWallet(main, me);
  const account = WP.acct.user(me.id);
  const rows = db.ledger.filter(l => l.account === account).sort((a, b) => a.at - b.at);
  let run = 0; rows.forEach(r => { run += r.amount; r._bal = run; });
  const bal = api.balance(me.id);
  const sum = t => rows.filter(r => t.includes(r.type)).reduce((a, r) => a + r.amount, 0);
  const filter = main.dataset.f || 'all';
  const TYPES = { demo_credit: 'Demo credit', demo_reset: 'Demo reset', entry: 'Pool entry', settlement: 'Simulated payout', refund: 'Entry credited back', reversal: 'Correction reversal' };
  const shown = rows.filter(r => filter === 'all' || r.type === filter).reverse();
  main.innerHTML = `
  <div class="pagehead"><div><h1>Wallet</h1><p>Your balance is the sum of the ledger below. Nothing changes without a recorded transaction.</p></div></div>
  <div class="split">
    <div class="stack-gap">
      <div class="walletcard"><span class="wm">DEMO</span>
        <div class="row between"><span style="font-weight:700;color:var(--gold-2)">Simulated balance</span>${WP.sampleTag('Not real money')}</div>
        <div class="amt" data-count="${bal}" data-fmt="ugx">${fmt.ugx(bal)}</div>
        <p style="color:#C9D3E3;margin:0">Play money only. Simulated balances can't be withdrawn, transferred or exchanged for anything of value.</p>
      </div>
      <div class="stats">
        <div class="stat"><small>Entries paid</small><b>${fmt.ugx(-sum(['entry']))}</b></div>
        <div class="stat"><small>Simulated winnings</small><b class="gold">${fmt.ugx(sum(['settlement']))}</b></div>
        <div class="stat"><small>Credited back</small><b>${fmt.ugx(sum(['refund']))}</b></div>
      </div>
      <section class="card"><div class="row between"><h2 style="margin:0">Transactions</h2>
        <select id="flt" aria-label="Filter transactions" style="width:auto"><option value="all">All types</option>${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${filter === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div class="scroll"><table class="stack"><thead><tr><th>Date (EAT)</th><th>Type</th><th>Details</th><th class="num">Amount</th><th class="num">Balance</th></tr></thead><tbody>
        ${shown.map(r => `<tr><td class="nowrap">${fmt.stamp(r.at)}</td><td>${esc(TYPES[r.type] || r.type)}</td><td>${esc(r.memo)}${r.poolId && q.pool(r.poolId) ? ` · <a href="pool.html#${esc(r.poolId)}">pool</a>` : ''}</td><td class="num"><b>${r.amount > 0 ? '+' : ''}${fmt.ugx(r.amount)}</b></td><td class="num">${fmt.ugx(r._bal)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No transactions of this type.</td></tr>'}
        </tbody></table></div></section>
    </div>
    <aside class="sticky stack-gap">
      <section class="card"><h3>Add play money</h3><p class="fine">Top up your simulated balance at any time${WP.db.live ? '' : ', or reset it'}. Cap: ${fmt.ugx(C.demo.maxBalance)}.</p>
        <div class="row"><button class="btn primary" id="top">${WP.icon('plus')} Add ${fmt.ugx(C.demo.topUpAmount)} play money</button>${WP.db.live ? '' : `<button class="btn ghost" id="reset">Reset to ${fmt.ugx(C.demo.startingBalance)}</button>`}</div></section>
      <section class="card" id="withdraw"><h3>Withdraw</h3><p class="fine">Preview only. Withdrawals stay switched off until the platform is licensed and connected to an approved payment provider.</p>
        <div class="field"><label for="wa">Amount to withdraw (UGX)</label><input id="wa" inputmode="numeric" value="${Math.max(0, bal)}"></div>
        <div id="wd" aria-live="polite"></div>
        <button class="btn primary block" disabled aria-disabled="true">Withdrawals are switched off</button></section>
      <section class="card"><h3>Deposit</h3><p class="fine">Real deposits are switched off in the demo.</p>
        <div class="row"><button class="btn ghost" disabled aria-disabled="true" title="Unavailable in demo">Deposit (unavailable)</button></div>
        <p class="fine">Payment provider: <b>${esc(C.payments.provider === 'none' ? 'not connected' : C.payments.provider)}</b>. We never store card details.</p></section>
    </aside>
  </div>`;
  const wd = () => { const raw = parseInt(main.querySelector('#wa').value.replace(/[,\s]/g, ''), 10) || 0; const amt = Math.max(0, Math.min(raw, Math.max(0, bal))); const w = WPEngine.withdrawalBreakdown(amt, C.rules.withdrawalFeeBps);
    main.querySelector('#wd').innerHTML = `<div class="bd"><div class="bd-row"><span>Amount withdrawn from balance</span><b>${fmt.ugx(w.amount)}</b></div><div class="bd-row minus"><span>Platform fee (${fmt.pct(w.feeBps)} of amount withdrawn)</span><b>${fmt.ugx(-w.fee)}</b></div><div class="bd-row total"><span>You would receive</span><b>${fmt.ugx(w.net)}</b></div></div>${raw > bal ? '<p class="form-err">That is more than your balance.</p>' : ''}<p class="fine">Plus any taxes or deductions the law requires. <strong>Demo only — no real money or payable prizes.</strong></p>`; };
  main.querySelector('#wa').addEventListener('input', wd); wd();
  main.querySelector('#flt').onchange = e => { main.dataset.f = e.target.value; WP.redraw(); };
  main.querySelector('#top').onclick = () => WP.run(() => api.demoTopUp()).then(a => { if (a) { WP.toast(fmt.ugx(a) + ' play money added', 'ok'); WP.refresh(); } });
  if (main.querySelector('#reset')) main.querySelector('#reset').onclick = () => WP.confirm('Reset demo balance?', `<p>Your simulated balance goes back to ${fmt.ugx(C.demo.startingBalance)}. The adjustment is recorded in the ledger.</p>`, 'Reset balance', () => WP.run(() => api.resetBalance()).then(r => { if (r !== undefined) { WP.toast('Balance reset', 'ok'); WP.refresh(); } }));
});

/* Real-money wallet: mobile money deposits and withdrawals through Nylon Pay.
   Shown only when the server says real money is switched on. */
function realWallet(main, me) {
  const { q, db, esc, fmt, api } = WP, w = db.wallet;
  const account = WP.acct.user(me.id);
  const rows = db.ledger.filter(l => l.account === account).sort((a, b) => a.at - b.at);
  let run = 0; rows.forEach(r => { run += r.amount; r._bal = run; });
  const bal = api.balance(me.id);
  const TYPES = { deposit: 'Deposit', withdrawal: 'Withdrawal', withdrawal_fee: 'Withdrawal fee', entry: 'Pool entry', prize: 'Prize', entry_refund: 'Entry credited back', reversal: 'Returned', demo_credit: 'Play money (old)', remainder: 'Remainder' };
  const STATUS = { pending: 'Waiting for PIN', processing: 'Processing', on_hold: 'On hold', successful: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
  const open = p => ['pending', 'processing', 'on_hold'].includes(p.status) && !p.needs_review;
  const phone = (q.me() || {}).contact || '';
  main.innerHTML = `
  <div class="pagehead"><div><h1>Wallet</h1><p>Deposit and withdraw with mobile money. Your balance is the sum of the ledger below.</p></div></div>
  <div class="split">
    <div class="stack-gap">
      <div class="walletcard">
        <div class="row between"><span style="font-weight:700;color:var(--gold-2)">Balance</span></div>
        <div class="amt" data-count="${bal}" data-fmt="ugx">${fmt.ugx(bal)}</div>
        <p style="color:#C9D3E3;margin:0">Payments by Nylon Pay (MTN and Airtel Mobile Money).</p>
        <div class="row" style="margin-top:12px"><a class="btn primary" href="#deposit">${WP.icon('plus')} Deposit</a><a class="btn ghost" href="#withdraw" style="color:#fff">Withdraw</a></div>
      </div>
      ${w.payments.length ? `<section class="card"><h2 style="margin-top:0">Recent deposits and withdrawals</h2>
        <div class="scroll"><table class="stack"><thead><tr><th>Date (EAT)</th><th>Type</th><th>Phone</th><th>Status</th><th class="num">Amount</th></tr></thead><tbody>
        ${w.payments.map(p => `<tr><td class="nowrap">${fmt.stamp(Date.parse(p.created_at))}</td><td>${p.direction === 'deposit' ? 'Deposit' : 'Withdrawal'}</td><td>${esc(p.phone)}</td>
          <td>${esc(p.needs_review ? 'Under review' : STATUS[p.status] || p.status)}${p.failure_reason && p.status !== 'successful' ? `<br><span class="fine">${esc(p.failure_reason)}</span>` : ''}</td>
          <td class="num"><b>${p.direction === 'deposit' ? '+' : '-'}${fmt.ugx(p.amount)}</b></td></tr>`).join('')}
        </tbody></table></div></section>` : ''}
      <section class="card"><h2 style="margin:0">Transactions</h2>
        <div class="scroll"><table class="stack"><thead><tr><th>Date (EAT)</th><th>Type</th><th>Details</th><th class="num">Amount</th><th class="num">Balance</th></tr></thead><tbody>
        ${rows.slice().reverse().map(r => `<tr><td class="nowrap">${fmt.stamp(r.at)}</td><td>${esc(TYPES[r.type] || r.type)}</td><td>${esc(r.memo)}${r.poolId && q.pool(r.poolId) ? ` · <a href="pool.html#${esc(r.poolId)}">pool</a>` : ''}</td><td class="num"><b>${r.amount > 0 ? '+' : ''}${fmt.ugx(r.amount)}</b></td><td class="num">${fmt.ugx(r._bal)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No transactions yet.</td></tr>'}
        </tbody></table></div></section>
    </div>
    <aside class="sticky stack-gap">
      <section class="card" id="deposit"><h3>Deposit</h3><p class="fine">We send a payment prompt to <b>${esc(phone)}</b>. Enter your mobile money PIN on your phone to approve it.</p>
        <div class="field"><label for="da">Amount (UGX)</label><input id="da" inputmode="numeric" placeholder="Minimum ${fmt.ugx(w.minDeposit)}"></div>
        <button class="btn primary block" id="dep">${WP.icon('plus')} Deposit</button></section>
      <section class="card" id="withdraw"><h3>Withdraw</h3><p class="fine">Sent to <b>${esc(phone)}</b>, the number on your account.</p>
        <div class="field"><label for="wa">Amount to withdraw (UGX)</label><input id="wa" inputmode="numeric" value="${Math.max(0, bal)}"></div>
        <div id="wd" aria-live="polite"></div>
        <button class="btn primary block" id="wdb">Withdraw</button></section>
    </aside>
  </div>`;
  const num = id => parseInt(main.querySelector(id).value.replace(/[,\s]/g, ''), 10) || 0;
  const wd = () => { const raw = num('#wa'), b = WPEngine.withdrawalBreakdown(Math.max(0, Math.min(raw, Math.max(0, bal))), w.feeBps);
    main.querySelector('#wd').innerHTML = `<div class="bd"><div class="bd-row"><span>Taken from your balance</span><b>${fmt.ugx(b.amount)}</b></div><div class="bd-row minus"><span>Fee (${fmt.pct(b.feeBps)})</span><b>${fmt.ugx(-b.fee)}</b></div><div class="bd-row total"><span>You receive</span><b>${fmt.ugx(b.net)}</b></div></div>${raw > bal ? '<p class="form-err">That is more than your balance.</p>' : ''}`; };
  main.querySelector('#wa').addEventListener('input', wd); wd();
  const busy = (btn, on) => { btn.disabled = on; btn.setAttribute('aria-busy', on ? 'true' : 'false'); };
  main.querySelector('#dep').onclick = e => { const btn = e.currentTarget; busy(btn, true);
    WP.run(() => api.deposit(num('#da'))).then(p => { busy(btn, false); if (p) { WP.toast(p.status === 'failed' ? 'Deposit failed' : 'Check your phone and enter your PIN', p.status === 'failed' ? 'err' : 'ok'); watch(p.id); WP.refresh(); } }); };
  main.querySelector('#wdb').onclick = e => { const btn = e.currentTarget, amt = num('#wa');
    WP.confirm('Withdraw ' + fmt.ugx(amt) + '?', `<p>The money is sent to ${esc(phone)} by mobile money. A fee of ${fmt.pct(w.feeBps)} applies.</p>`, 'Withdraw', () => { busy(btn, true);
      WP.run(() => api.withdraw(amt)).then(p => { busy(btn, false); if (p) { WP.toast('Withdrawal requested', 'ok'); watch(p.id); WP.refresh(); } }); }); };
  // Check open payments a few times so the page updates without a reload.
  function watch(id, tries = 0) {
    if (tries > 20) return;
    setTimeout(() => api.paymentStatus(id).then(p => { if (open(p)) watch(id, tries + 1); else WP.backend.sync(); }).catch(() => {}), tries < 6 ? 5000 : 15000);
  }
  if (!main.dataset.watching) { main.dataset.watching = '1'; w.payments.filter(open).forEach(p => watch(p.id)); }
}
