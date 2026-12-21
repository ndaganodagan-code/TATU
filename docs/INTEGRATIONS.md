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

## Payments and payouts: Nylon Pay (`server/payments/nylonpay.mjs`)

Provider: **Nylon Pay** (mobile money collections and payouts in UGX), REST API
https://docs.nylonpay.com/docs/rest. Real money stays **off** until both switches below are on.

How it works:
1. **Deposit** (`POST /api/wallet/deposit`): the database records a pending request
   (`payment_requests`), then Nylon Pay sends a PIN prompt to the phone number on the player's account.
   Nothing is credited until Nylon Pay confirms it; the confirmed amount must match the request
   (a mismatch is held for review and never credited).
2. **Withdrawal** (`POST /api/wallet/withdraw`): the amount leaves the balance at once (net to the
   `payments` clearing account, fee to `platform`), then Nylon Pay pays out to the account's own phone
   number. If the payout fails or is cancelled, the full amount goes back to the player.
3. **Webhook** `POST /api/payments/nylonpay/webhook`: HMAC-SHA256 of the raw body with the webhook
   secret (`x-nylon-signature`), body timestamp within 5 minutes. Repeated deliveries change nothing.
4. **Status checks**: the wallet page polls open requests, and the scheduled job
   `api/cron/reconcile-payments` (every 5 minutes) asks Nylon Pay about anything still open, in case a webhook
   was missed.
5. Limits (database settings): `min_deposit` (1,000), `max_deposit` (5,000,000), `min_withdrawal`
   (5,000 received, Nylon Pay's mobile money minimum), `withdrawal_fee_bps`.

### Switching it on
Only once TATU holds the licence it needs for real-money play in Uganda.
1. Vercel > Project > Settings > Environment Variables (never in the repo):
   `PAYMENTS_PROVIDER=nylonpay`, `NYLONPAY_API_KEY` (npk_...), `NYLONPAY_API_SECRET` (nps_...),
   `NYLONPAY_WEBHOOK_SECRET`. Use sandbox keys first.
   Sandbox keys never prompt a real phone. While testing, also set `NYLONPAY_SANDBOX` to `success`
   (payments are approved automatically), `fail`, or `pin` (approve with the PIN on the Nylon Pay
   dashboard's phone simulator). **Remove it before switching to live keys**: Nylon Pay rejects it there.
2. Nylon Pay dashboard: set the webhook URL to `https://<your site>/api/payments/nylonpay/webhook`.
3. Apply migration `20261220120000_tatu_nylon_pay.sql`.
4. Settle or refund every open pool, then in the Supabase SQL editor run
   `SELECT public.reset_play_money();` so no play money can be withdrawn as cash.
5. `UPDATE public.settings SET value = 'true' WHERE key = 'real_money_enabled';`
   From then on play-money top-ups stop and new players start at UGX 0.
6. Update the site's "Play money" banner, footer and help text, which still say nothing is real money.
