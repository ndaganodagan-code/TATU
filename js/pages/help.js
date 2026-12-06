/* Help, rules, fees, privacy, responsible play, demo and compliance */
WP.page('help.html', main => {
  const { fmt, esc } = WP, C = WP_CONFIG, R = C.rules, E = WPEngine;
  main.innerHTML = `
  <div class="pagehead"><div><h1>Help and rules</h1><p>Everything about how ${esc(C.brand.name)} works, in plain language.</p></div></div>
  <nav class="toc" aria-label="Sections"><a href="#how">How it works</a><a href="#rules">Rules</a><a href="#fees">Prizes and withdrawals</a><a href="#groups">Private groups</a><a href="#responsible">Responsible play</a><a href="#privacy">Privacy</a><a href="#demo">Demo and compliance</a><a href="#faq">FAQ</a></nav>
  <div class="split"><article class="prose">
    <h2 id="how">How it works</h2>
    <ol><li>Choose a pool. Public pools come in six entry levels: ${C.publicEntryLevels.map(fmt.ugx).join(', ')}. Each level is a separate pool with its own pot.</li>
      <li>For every fixture on the ticket, pick <b>1</b> (home win), <b>X</b> (draw) or <b>2</b> (away win).</li>
      <li>Review your ticket and the fee breakdown, then confirm. You can edit until the pool locks.</li>
      <li>After the matches, results are confirmed (automatically a few hours after full time, or by an administrator). Each correct pick is 1 point, and the most points wins the prize. Other players' picks are never shown, only the leaderboard.</li></ol>
    <h2 id="rules">Rules</h2>
    <ol>
      <li>Each pool belongs to one game week and a defined set of fixtures. If a pool uses only some of the week's fixtures, it is labelled as a subset and shows how many fixtures the ticket contains.</li>
      <li>You make one prediction per fixture: home team wins, draw, or away team wins.</li>
      <li>Your ticket scores one point for each correct prediction.</li>
      <li>The ticket with the highest score wins the pool.</li>
      <li>If several tickets tie on the highest score, the prize amount is divided equally between them. ${R.remainderPolicy === 'platform' ? 'If the prize can\'t be divided into whole shillings, the few leftover shillings go to the platform rounding account and are shown on the results page.' : ''}</li>
      <li>Every entry goes into the prize pot. Winnings are credited to your balance in full.</li>
      <li><b>Withdrawal fee:</b> when withdrawals are available, a platform fee of ${fmt.pct(R.withdrawalFeeBps)} is deducted from each amount you withdraw. The exact amount you'll receive is shown before you confirm. Any taxes or legally required deductions are applied as the law requires.</li>
      <li>Public pools include at least ${R.minFixturesPerPool} matches${Object.keys(C.publicPoolMatchCaps || {}).length ? ' (except ' + Object.entries(C.publicPoolMatchCaps).map(([l, n]) => fmt.ugx(+l) + ' pools: up to ' + n + ' matches chosen by TATU').join(', ') + ')' : ''}; private group pools at least ${R.minFixturesPrivatePool}. The prize pot and tie split are shown before you enter.</li>
      <li>There are no odds. Prizes are never multiplied by odds.</li>
      <li>One ticket per player per pool.</li>
      <li>A pool locks automatically the moment its first included match kicks off. After that, nobody can join, edit a prediction or replace a ticket.</li>
      <li>Outcomes use the result after 90 minutes plus stoppage time. Extra time and penalties don't count unless a pool's rules say otherwise.</li>
      <li>If a match is postponed, abandoned or cancelled, its status is shown and it is excluded from scoring. Your ticket is never changed. ${R.refundIfAllVoid ? 'If every match in a pool is void, all entries are credited back.' : ''}</li>
      <li>Results entered by hand record their source and time, and an administrator must confirm them before payouts are calculated.</li>
      <li>After settlement, results and tickets are read-only. Corrections go through a documented admin process that reverses and recalculates the payout, with an audit record.</li></ol>
    <h2 id="fees">Prize and withdrawal calculator</h2>
    <div class="card"><div class="cols2"><div class="field"><label for="cf">Entry fee (UGX)</label><input id="cf" inputmode="numeric" value="5000"></div><div class="field"><label for="ce">Entries</label><input id="ce" inputmode="numeric" value="40"></div></div><div class="cols2"><div class="field"><label for="cw">Tickets tied on top score</label><input id="cw" inputmode="numeric" value="3"></div><div class="field"><label for="cx">Amount withdrawn (UGX)</label><input id="cx" inputmode="numeric" value="50000"></div></div><div id="calc" aria-live="polite"></div></div>
    <h2 id="groups">Private groups</h2>
    <p>Anyone signed in can create a group, share its invite code or link, and run pools for members. The owner chooses the fixtures and an entry fee from ${fmt.ugx(C.privatePoolFee.min)} to ${fmt.ugx(C.privatePoolFee.max)}. All other rules match public pools. Owners can't alter predictions, scores or results, and can't edit a pool once it locks. Group pools are visible only to approved members. Every settings change is logged.</p>
    <h2 id="responsible">Responsible play</h2>
    <ul><li>${R.minAge}+ only. We ask you to confirm your age when you sign up; a live service would verify it.</li>
      <li>Set a weekly entry limit or take a break of 1, 7 or 30 days from your <a href="profile.html#break">profile</a>.</li>
      <li>Only play with money you can afford to lose. Never chase losses.</li>
      <li>If predictions stop being fun, or you feel you can't stop, take a break and talk to someone you trust or a qualified counselling service in Uganda.</li></ul>
    <h2 id="privacy">Privacy</h2>
    <p>The demo stores everything in your browser only; nothing is sent to a server. A production service would collect only what it needs (name, phone or email, age confirmation, tickets and wallet history), keep payment card details with the licensed payment provider and never on our servers, protect private group data so only members can see it, and follow Uganda's Data Protection and Privacy Act. The final privacy notice must be written with a qualified adviser.</p>
    <h2 id="demo">Demo and compliance</h2>
    <p><strong>Demo only — no real money or payable prizes.</strong> This product involves entry fees, pooled money and cash prizes, so it is treated as a regulated betting or pool betting product. In this demo:</p>
    <ul><li>All balances, entries, fees and prizes are simulated. They can't be withdrawn, transferred or exchanged.</li><li>Real deposits, withdrawals and cash prizes are switched off.</li><li>${esc(C.brand.name)} is not licensed and makes no claim to be.</li><li>Clubs, fixtures, scores and players are sample data, not real.</li></ul>
    <p>Real-money features stay off until the operator has confirmed the applicable Uganda licences, tax requirements, age rules, payment-provider approval and other regulatory requirements with qualified local advisers and the relevant regulator.</p>
    <h2 id="faq">FAQ</h2>
    <details><summary><b>Can I enter the same pool twice?</b></summary><p>No. One ticket per player per pool. You can edit it until it locks, and play other entry levels.</p></details>
    <details><summary><b>What if nobody gets every match right?</b></summary><p>The highest score still wins, even if it's 3 out of 8.</p></details>
    <details><summary><b>What happens to a postponed match?</b></summary><p>It's excluded from scoring for everybody. Your picks stay as you made them.</p></details>
    <details><summary><b>Why do results take time to confirm?</b></summary><p>An administrator checks each result and its source before any payout is calculated.</p></details>
  </article>
  <aside class="sticky stack-gap"><section class="card"><h3>Current defaults</h3><dl class="kv"><dt>Matches per pool</dt><dd>At least ${R.minFixturesPerPool} public, ${R.minFixturesPrivatePool} private</dd><dt>Withdrawal fee</dt><dd>${fmt.pct(R.withdrawalFeeBps)} of amount withdrawn</dd><dt>Tickets per pool</dt><dd>${R.maxTicketsPerPool}</dd><dt>Lock</dt><dd>At the first kick-off</dd><dt>Result basis</dt><dd>90 min + stoppage</dd><dt>Void matches</dt><dd>Excluded from scoring</dd><dt>Minimum age</dt><dd>${R.minAge}</dd><dt>Time zone</dt><dd>${esc(C.tzLabel)} (UTC+3)</dd></dl></section>
    <section class="card" id="contact"><h3>Contact us</h3><p class="fine">Questions, account help or password resets: email <a href="mailto:${esc(C.brand.supportEmail)}">${esc(C.brand.supportEmail)}</a>. For password resets, write from anywhere but include the phone number you signed up with.</p></section></aside></div>`;
  const calc = () => {
    const v = id => Math.max(0, parseInt(main.querySelector(id).value.replace(/[,\s]/g, ''), 10) || 0);
    const fee = Math.min(v('#cf'), 10000000), n = Math.min(v('#ce'), 100000), w = Math.max(1, Math.min(v('#cw'), n || 1));
    const b = E.potBreakdown(fee, n, R.platformFeeBps), s = E.splitPrize(b.prize, w);
    const wd = E.withdrawalBreakdown(Math.min(v('#cx'), 100000000), R.withdrawalFeeBps);
    main.querySelector('#calc').innerHTML = `<div class="bd"><div class="bd-row total"><span>Prize pot (${fmt.num(n)} × ${fmt.ugx(fee)})</span><b>${fmt.ugx(b.prize)}</b></div><div class="bd-row"><span>Each of ${w} winner${w > 1 ? 's' : ''} gets</span><b>${fmt.ugx(s.share)}</b></div><div class="bd-row"><span>Rounding remainder</span><b>${fmt.ugx(s.remainder)}</b></div><div class="bd-row"><span>Withdraw ${fmt.ugx(wd.amount)}: withdrawal fee ${fmt.pct(wd.feeBps)}</span><b>${fmt.ugx(-wd.fee)}</b></div><div class="bd-row total"><span>You would receive</span><b>${fmt.ugx(wd.net)}</b></div></div><p class="fine">Simulated example. Withdrawals are not available in the demo.</p>`;
  };
  main.querySelectorAll('#cf,#ce,#cw,#cx').forEach(i => i.addEventListener('input', calc)); calc();
  const h = WP.hash(); if (h) setTimeout(() => { const el = document.getElementById(h); if (el) el.scrollIntoView(); }, 30);
});
