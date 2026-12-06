/*
 * TATU: product configuration.
 * Change the brand, colours and business rules here. Every value below is
 * an MVP default; items marked [DECISION] depend on a business or regulatory
 * decision and must be confirmed with qualified Ugandan advisers and the
 * relevant regulator before any real-money launch.
 */
(function (root) {
  const CONFIG = {
    brand: {
      name: 'TATU',
      tagline: 'Three calls. One pot.',
      logoMark: 'assets/logo-mark.svg',
      // Colours live as CSS variables in css/app.css (:root block "BRAND").
      supportEmail: 'tatubynotoriety@gmail.com' // official TATU contact address
    },
    locale: 'en-UG',
    timeZone: 'Africa/Kampala', // East Africa Time, UTC+3, no daylight saving
    tzLabel: 'EAT',
    currency: 'UGX',

    // ---- Money mode -------------------------------------------------------
    // HARD GATE. Real deposits, withdrawals and cash prizes stay unavailable
    // while this is false. Flipping it alone does nothing: a licensed payment
    // provider must also be configured server-side (see js/integrations/payments.js).
    realMoneyEnabled: false, // [DECISION] licence, tax, provider approval
    demo: {
      startingBalance: 100000, // simulated UGX given to every demo account
      topUpAmount: 50000,
      maxBalance: 500000
    },

    // ---- Game rules (MVP defaults from the product brief) -----------------
    rules: {
      // Fee model [DECISION]: no fee is taken from pool pots, so winners are credited
      // the full prize. The platform fee is charged on withdrawal instead.
      platformFeeBps: 0, // fee taken from the entry pot at settlement (0 = none)
      withdrawalFeeBps: 1000, // 10.00% deducted from each withdrawal amount
      minFixturesPerPool: 20, // every public pool must include at least this many matches
      minFixturesPrivatePool: 10, // private (group) pools: the owner ticks at least this many
      maxTicketsPerPool: 1, // one ticket per player per pool (configurable later)
      lockLeadMinutes: 0, // pool locks this many minutes before first kick-off (0 = at kick-off)
      closingSoonMinutes: 180, // "Closing soon" badge window
      outcomeBasis: 'regular_time', // 90 minutes plus stoppage time; no extra time or penalties
      voidPolicy: 'exclude', // postponed / abandoned / cancelled fixtures are excluded from scoring
      refundIfAllVoid: true, // if every fixture in a pool is void, entries are credited back
      remainderPolicy: 'platform', // indivisible UGX left after an equal tie split goes to the platform rounding account [DECISION]
      requireResultConfirmation: true, // manual results need admin confirmation before settlement
      minAge: 18 // [DECISION] confirm the legal minimum age
    },

    publicEntryLevels: [1000, 2000, 5000, 10000, 20000, 50000],
    // Public pools at these entry levels take at most this many matches, chosen by
    // the admin (the feed doesn't create them). Levels not listed use every match.
    publicPoolMatchCaps: { 20000: 10, 50000: 5 },
    privatePoolFee: { min: 500, max: 200000, step: 500 },

    // ---- Integrations (server-side in production) -------------------------
    footballData: {
      provider: 'football-data.org', // chosen provider; the key lives in server/.env only
      note: 'No feed loaded: admins enter fixtures and results by hand, or start server/serve.mjs with a key.',
      autoCreatePublicPools: true // make the six public pools for each feed week with enough matches
    },
    payments: { provider: 'none', note: 'Disabled. No payment provider is connected in the demo.' }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = CONFIG;
  else root.WP_CONFIG = CONFIG;
})(typeof window !== 'undefined' ? window : globalThis);
