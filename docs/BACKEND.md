# TATU backend (Supabase)

Players open an account with full name, Ugandan mobile number, date of birth (18+),
district and a password, then log in with **phone number and password only**.

## Parts
- `supabase/migrations/` – tables, row level security and all game logic as `api_*`
  database functions (entries, one ticket per pool, pick lock, settlement with tie split,
  void matches, refunds, reversal, groups, admin). Money is a double-entry ledger.
- `server/api/` – Node API (no npm packages). Mounted by `server/serve.mjs` under `/api`
  when `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set in `server/.env`.
  Sessions are HttpOnly cookies; writes need the `X-TATU: 1` header; login and sign-up
  are rate limited.
- Football sync: every full and live sync is also written to Supabase, which creates the
  six public pools for each week with at least 20 upcoming matches.

## Setup
1. Apply the migrations in order (already done on the TATU project).
2. Copy `server/.env.example` to `server/.env`, paste the secret key into
   `SUPABASE_SERVICE_ROLE_KEY`, then run `node server/serve.mjs`.
3. Open an account on the site, then make yourself admin in the Supabase SQL Editor:
   `update profiles set role = 'admin' where phone_e164 = '+2567XXXXXXXX';`

Phone log-in uses a private sign-in address per number (`AUTH_IDENTITY=alias`, default),
so no SMS provider is needed. Set `AUTH_IDENTITY=phone` to use Supabase's phone provider instead.

## Tests
- Database: `PGHOST=... sh tests/db/run.sh` (local PostgreSQL)
- API: `node --test tests/api/api.test.mjs`
- Rules engine: `node --test tests/engine.test.js`

## Live mode (the site on Supabase)

When `/api/config` reports a backend, the site switches to live mode and never shows sample data:

- `GET /api/state` returns everything the visitor may see in one read: fixtures, visible pools (public, plus private pools of the player's groups), the player's tickets (everyone's picks only after a pool locks), groups, wallet and notifications. Logged-out visitors get the public part.
- `GET /api/groups/preview?code=ABC123` shows which group an invite link is for, before joining.
- Every action (join a group, approve a member, create a private pool, enter or edit a ticket, demo top-up) goes to the server, then the page reloads its copy from `/api/state`. Pages refresh it every minute.
- Group settings edits, balance resets and most admin tools that only existed in the demo say "not available on the live site yet" instead of changing only one browser.
