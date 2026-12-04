/* Open an account (name, phone, date of birth, district, password) and log in
   with phone number and password only. Uses the Supabase-backed server when it
   is running (js/backend.js); otherwise accounts stay in this browser as a demo. */
WP.page('auth.html', main => {
  const { esc, api, db } = WP, C = WP_CONFIG;
  const mode = WP.hash() === 'signup' ? 'signup' : 'signin';
  const me = WP.q.me();
  const go = () => { let r = 'pools.html'; try { r = sessionStorage.getItem('wp-return') || r; sessionStorage.removeItem('wp-return'); } catch (e) {} location.href = r; };
  const demo = db.users.find(u => u.handle === 'demoplayer'), admin = db.users.find(u => u.handle === 'sampleadmin');
  const DISTRICTS = ['Kampala', 'Wakiso', 'Mukono', 'Entebbe', 'Jinja', 'Mbarara', 'Gulu', 'Lira', 'Mbale', 'Masaka', 'Arua', 'Fort Portal (Kabarole)', 'Hoima', 'Kasese', 'Soroti', 'Tororo', 'Iganga', 'Mityana', 'Mubende', 'Kabale', 'Busia', 'Masindi', 'Luweero', 'Mpigi', 'Kayunga', 'Bushenyi', 'Ntungamo', 'Moroto', 'Kitgum', 'Adjumani'];

  // Latest date of birth allowed: today in Kampala minus the minimum age.
  const k = new Date(Date.now() + 3 * 3600e3);
  const maxDob = new Date(Date.UTC(k.getUTCFullYear() - C.rules.minAge, k.getUTCMonth(), k.getUTCDate())).toISOString().slice(0, 10);

  async function hash(phone, pw) {
    const data = new TextEncoder().encode('tatu-demo|' + phone + '|' + pw);
    const buf = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function render(online) {
    main.innerHTML = `
    <div style="max-width:520px;margin:0 auto">
      <h1>${mode === 'signup' ? 'Open your TATU account' : 'Welcome back'}</h1>
      <p class="muted">${mode === 'signup' ? 'You need your name, phone number and date of birth. You log in with your phone number and password.' : 'Log in with your phone number and password.'}
        New accounts get ${WP.fmt.ugx(C.demo.startingBalance)} in simulated funds.</p>
      ${me ? `<div class="demo-note">${WP.icon('info')}<span>You're logged in as <strong>${esc(me.name)}</strong>. <button class="linkbtn" id="out">Log out</button></span></div><br>` : ''}
      <div class="seg" role="tablist" aria-label="Account"><a href="#signin" role="tab" aria-selected="${mode === 'signin'}">Log in</a><a href="#signup" role="tab" aria-selected="${mode === 'signup'}">Open account</a></div>
      <form class="card" id="f" novalidate style="margin-top:14px">
        ${mode === 'signup' ? `
        <div class="field"><label for="full_name">Full name</label><input id="full_name" autocomplete="name" required maxlength="60" placeholder="First and last name"></div>` : ''}
        <div class="field"><label for="phone">Phone number</label><input id="phone" type="tel" autocomplete="tel" inputmode="tel" placeholder="0772 123 456" required><small>Ugandan mobile number. ${mode === 'signup' ? 'This is what you log in with.' : ''}</small></div>
        ${mode === 'signup' ? `
        <div class="field"><label for="date_of_birth">Date of birth</label><input id="date_of_birth" type="date" max="${maxDob}" min="1900-01-01" required><small>You must be ${C.rules.minAge} or older.</small></div>
        <div class="field"><label for="district">District</label><input id="district" list="districts" autocomplete="address-level2" maxlength="60" placeholder="e.g. Kampala"><datalist id="districts">${DISTRICTS.map(d => `<option value="${esc(d)}">`).join('')}</datalist></div>` : ''}
        <div class="field"><label for="password">Password</label><input id="password" type="password" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" minlength="8" maxlength="72" required>
          ${mode === 'signup' ? '<small>At least 8 characters, with letters and numbers.</small>' : ''}</div>
        ${mode === 'signup' ? `
        <div class="field"><label for="password2">Confirm password</label><input id="password2" type="password" autocomplete="new-password" maxlength="72" required></div>` : ''}
        <label class="check"><input type="checkbox" id="show"> <span>Show password</span></label><br>
        ${mode === 'signup' ? `<label class="check"><input type="checkbox" id="terms"> <span>I am ${C.rules.minAge} or older, I understand balances are simulated, and I accept the <a href="help.html#rules">rules</a> and <a href="help.html#privacy">privacy notice</a>.</span></label><br>` : ''}
        <p class="form-err" id="err" role="alert"></p>
        <button class="btn primary block" id="go">${mode === 'signup' ? 'Open account' : 'Log in'}</button>
        ${mode === 'signin' ? '<p class="fine" style="margin-top:10px">Forgot your password? Email <a href="mailto:${esc(C.brand.supportEmail)}">${esc(C.brand.supportEmail)}</a> with the phone number you signed up with.</p>' : ''}
      </form>
      ${online ? `<p class="fine" style="margin-top:12px">${WP.icon('shield')} Your account is stored securely on the TATU server. Passwords are never stored in plain text.</p>` : `
      <p class="fine" style="margin-top:12px">${WP.icon('info')} Demo mode: the TATU server is not running, so this account is kept only in this browser.</p>
      <section class="card" style="margin-top:16px"><h3>Quick sample accounts</h3><p class="fine">Pre-filled sample data to explore the demo. Both are clearly marked sample accounts.</p>
        <div class="row"><button class="btn ghost" data-as="${esc(demo && demo.id)}">${WP.icon('user')} Demo Player</button><button class="btn ghost" data-as="${esc(admin && admin.id)}">${WP.icon('shield')} Sample Admin</button></div></section>`}
    </div>`;

    const $ = id => main.querySelector('#' + id);
    const val = id => ($(id) || {}).value || '';
    const out = $('out'); if (out) out.onclick = async () => { await WP.backend.logout(); WP.refresh(); };
    main.querySelectorAll('[data-as]').forEach(b => b.onclick = () => { api.signInAs(b.dataset.as); if (b.textContent.includes('Admin')) { try { sessionStorage.setItem('wp-return', 'admin.html'); } catch (e) {} } go(); });
    $('show').onchange = e => main.querySelectorAll('input[type=password],input[data-pw]').forEach(i => { i.type = e.target.checked ? 'text' : 'password'; i.dataset.pw = 1; });

    $('f').onsubmit = async e => {
      e.preventDefault();
      const err = $('err'), btn = $('go');
      main.querySelectorAll('[aria-invalid]').forEach(i => i.removeAttribute('aria-invalid'));
      const problem = (msg, field) => { err.textContent = msg; if (field && $(field)) { $(field).setAttribute('aria-invalid', 'true'); $(field).focus(); } };
      err.textContent = '';
      if (mode === 'signup') {
        if (!val('full_name').trim()) return problem('Enter your full name.', 'full_name');
        if (!val('phone').trim()) return problem('Enter your phone number.', 'phone');
        if (!val('date_of_birth')) return problem('Enter your date of birth.', 'date_of_birth');
        if (val('date_of_birth') > maxDob) return problem(`You must be ${C.rules.minAge} or older to open an account.`, 'date_of_birth');
        if (val('password').length < 8) return problem('Use at least 8 characters for your password.', 'password');
        if (val('password') !== val('password2')) return problem('The two passwords do not match.', 'password2');
        if (!$('terms').checked) return problem('Please confirm your age and accept the rules.', 'terms');
      } else if (!val('phone').trim() || !val('password')) return problem('Enter your phone number and password.', val('phone').trim() ? 'password' : 'phone');

      btn.disabled = true; btn.textContent = mode === 'signup' ? 'Opening account…' : 'Logging in…';
      try {
        if (online) {
          if (mode === 'signup') await WP.backend.register({ full_name: val('full_name'), phone: val('phone'), date_of_birth: val('date_of_birth'), district: val('district'), password: val('password'), accept_terms: true });
          else await WP.backend.login(val('phone'), val('password'));
        } else {
          let phone; try { phone = api.normPhone(val('phone')); } catch (x) { throw Object.assign(new Error('Enter a Ugandan mobile number like 0772 123 456.'), { userFacing: true, field: 'phone' }); }
          const passwordHash = await hash(phone, val('password'));
          if (mode === 'signup') api.signUp({ name: val('full_name'), phone: val('phone'), passwordHash, dateOfBirth: val('date_of_birth'), district: val('district'), ageOk: val('date_of_birth') <= maxDob });
          else api.signIn({ phone: val('phone'), passwordHash });
        }
        go();
      } catch (x) {
        problem(x.userFacing ? x.message : 'Something went wrong. Please try again.', x.field);
        btn.disabled = false; btn.textContent = mode === 'signup' ? 'Open account' : 'Log in';
      }
    };
  }

  main.innerHTML = '<p class="muted">Loading…</p>';
  WP.backend.ready.then(render);
});
