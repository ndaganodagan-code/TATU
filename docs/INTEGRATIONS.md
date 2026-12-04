# Integrations

## Football data (`js/integrations/football-data.js`)

Provider: **football-data.org** (chosen). API-Football is also wired as an alternative
(`FOOTBALL_PROVIDER=api-football`).

How it works:
1. `server/sync.mjs` calls `GET /v4/matches?competitions=…&dateFrom=…&dateTo=…` with the
   `X-Auth-Token` header (key from `server/.env`), maps each match to a TATU fixture and groups them
   into game weeks (Tuesday 00:00 to Monday 23:59 EAT). Output: `data/fixtures.json`.
2. `server/serve.mjs` runs a full sync every `SYNC_FULL_MINUTES` and a live refresh
   (`status=LIVE`, one request) every `SYNC_LIVE_SECONDS`. Stay within your plan's rate limit.
3. Every page loads `data/fixtures.json` and merges it (`WP.api.mergeFeed`): new fixtures are added,
   kick-off times update only while no pool containing them has locked, live scores update, and
   finished results arrive **unconfirmed** with source "football-data.org feed".
4. Outcomes use the score after 90 minutes plus stoppage time: `score.fullTime` for regular matches,
   `score.regularTime` when a match went to extra time or penalties. Awarded matches have no
   automatic result; an admin decides.
5. An admin confirms results before settlement. If the provider later changes a confirmed or settled
   score, the admin sees a warning and can use **Correct result**.
6. Weeks with at least `minFixturesPerPool` (20) upcoming matches get the six public pools automatically
   (`footballData.autoCreatePublicPools`).

Free tier: 12 competitions, 10 requests a minute, delayed scores. For real-time live scores buy
football-data.org's live add-on (or switch provider) before launch.

Never invent fixtures, scores or live results.

## Payments and payouts (`js/integrations/payments.js`)

Disabled. The adapter refuses every call while `realMoneyEnabled` is false, and the wallet's Deposit
and Withdraw buttons stay disabled.

When — and only when — the operator holds the required licences and an approved provider (for example a
mobile-money aggregator approved for gaming) is contracted:
1. Implement `createDeposit`, `createPayout` and `handleWebhook` server-side. Verify webhook signatures; use
   idempotency keys; never store card or wallet credentials (keep only `provider_ref`).
2. A confirmed deposit posts a `deposit` ledger transaction; entries keep posting `entry` transactions.
3. After an admin settles a pool, payouts are queued from `settlement_lines`; each successful disbursement
   posts a `withdrawal`/payout transaction with `is_simulated = false`.
4. Add KYC / age verification (`users.age_verified_at`), responsible-play limits and tax withholding as the
   regulator requires before enabling.
5. Flip `realMoneyEnabled` in **server** config. Client config alone must never enable money movement.
