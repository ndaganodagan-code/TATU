# Running TATU on Vercel (free)

Live site: https://tatu-dun.vercel.app (Vercel project `tatu`). Vercel deploys the `main` branch on GitHub automatically, so merging a pull request deploys it.
There is no framework: `scripts/vercel-build.mjs` copies the pages, styles, scripts and images
into `public/`, and the files in `api/` run as Vercel Functions (the same server code as the
local server and the old Netlify functions).

| File | What it does |
|---|---|
| `api/main.mjs` | Every `/api/*` request (vercel.json rewrites them here): sign-up, log-in, wallet, pools, tickets, groups, admin, the Nylon Pay webhook. |
| `api/feed.mjs` | Serves `/data/fixtures.json` from Supabase. |
| `api/cron/sync-fixtures.mjs` | Pulls fixtures and scores from football-data.org into Supabase. |
| `api/cron/reconcile-payments.mjs` | Asks Nylon Pay about deposits and withdrawals that are still open. |

## Schedules

Vercel's free plan only runs cron jobs once a day, so `.github/workflows/schedules.yml` calls the two
cron endpoints from GitHub Actions: fixtures every 10 minutes, payments every 5. The endpoints only
run when called with `Authorization: Bearer <CRON_SECRET>`; set the same random `CRON_SECRET` in
Vercel and as a GitHub repository secret. GitHub may start scheduled runs a few minutes late.
If the site moves to another address, set the repository variable `TATU_SITE_URL`.

## Environment variables (Vercel > Project > Settings > Environment Variables)

The same names as before: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `FOOTBALL_PROVIDER`,
`FOOTBALL_API_KEY`, plus `CRON_SECRET`, and for real payments `PAYMENTS_PROVIDER`,
`NYLONPAY_API_KEY`, `NYLONPAY_API_SECRET`, `NYLONPAY_WEBHOOK_SECRET`. After changing one, redeploy.

Nylon Pay's webhook URL is `https://<site>/api/payments/nylonpay/webhook`.
