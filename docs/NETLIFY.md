# Running TATU on Netlify (free)

**TATU now runs on Vercel: see [VERCEL.md](VERCEL.md).** The Netlify setup below is kept for reference.

Old site: https://tatuuganda.netlify.app (Netlify project `tatuuganda`, deployed automatically from the `main` branch on GitHub). After changing an environment variable, trigger a new deploy so the functions pick it up.

Netlify serves the pages and runs three small functions:

| Function | What it does |
|---|---|
| `netlify/functions/api.mjs` | Every `/api/*` request: sign-up, log-in (phone + password), wallet, pools, tickets, groups, admin. Same code as `server/api`. |
| `netlify/functions/feed.mjs` | Serves `/data/fixtures.json` from Supabase so pages always see the latest fixtures and scores. |
| `netlify/functions/sync-fixtures.mjs` | Every 10 minutes: pulls fixtures and scores from football-data.org into Supabase. Supabase creates each week's public pools. |

## Environment variables (Netlify > Site configuration > Environment variables)

| Name | Value | Secret? |
|---|---|---|
| `SUPABASE_URL` | `https://zyjctzlhodemwvncqtrc.supabase.co` | no |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase > Project Settings > API Keys > secret key | **yes** |
| `FOOTBALL_PROVIDER` | `football-data` | no |
| `FOOTBALL_API_KEY` | your football-data.org token | **yes** |

Scope them to **Functions**, then redeploy. (The code also accepts the misspelled `FOOTBAL_API_KEY`, which is how the live key was first saved.) If fixtures stop updating, check the `sync-fixtures` function log: a skipped run names the missing settings. Secrets go only in Netlify's settings, never in the code.

The local server (`node server/serve.mjs` or `Start-TATU.bat`) still works the same way.
