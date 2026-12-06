# TATU · football prediction pools (demo)

*Three calls. One pot.* A mobile-first prediction pool platform for Uganda.
Players pick **1 / X / 2** (home win, draw, away win) for each fixture in a game week; the ticket
with the most correct calls wins the prize pot, and ties split it equally.

> **Demo only — no real money or payable prizes.** All balances, entries, fees and prizes are
> simulated. Clubs, fixtures, scores and players are sample data. Real-money features are switched
> off (`realMoneyEnabled: false`) and must stay off until the operator has confirmed Uganda
> licensing, tax, age rules, payment-provider approval and other requirements with qualified
> local advisers and the regulator. TATU is not licensed and does not claim to be.

## Run it

No build step and no dependencies (Node 18+ for the server).

**With real fixtures and scores (football-data.org):**

```bash
cd tatu
cp server/.env.example server/.env     # then paste your key into FOOTBALL_API_KEY
node server/serve.mjs                  # open http://localhost:8080
```

`serve.mjs` serves the site, pulls fixtures for EPL, La Liga, Serie A, Bundesliga, Ligue 1,
Eredivisie, Primeira Liga, Championship and the Champions League into `data/fixtures.json`,
refreshes live scores every 2 minutes, and the pages load that file. Each week (Tuesday to Monday,
EAT) with at least 20 upcoming matches automatically gets the six public pools. Get a free key at
https://www.football-data.org/client/register. The free tier's scores are delayed; real-time scores
need their paid live add-on. The key stays in `server/.env` and never reaches the browser.

**Sample data only:** `python3 -m http.server 8080`, or open `index.html` from disk.

* **Sample accounts:** on the sign-in page use *Demo Player* (has tickets, a tie win and a group)
  or *Sample Admin* (admin dashboard). You can also sign up with any Ugandan phone number or email.
* **Reset:** footer › *Reset demo data*, or Admin › Settings.
* **Sample data:** without a data feed, three game weeks of 24 fictional matches each (two made-up leagues) are clearly labelled as sample data.
* **Demo clock:** Admin › Overview moves the demo clock forward so you can watch pools lock.
* **Tests:** `node --test tests/engine.test.js` (scoring, fee, tie split, lock, void handling).

## Pages

| Screen | File |
|---|---|
| Landing | `index.html` |
| Sign up / sign in | `auth.html#signup`, `auth.html#signin` |
| Profile and settings (limits, take a break) | `profile.html` |
| Public pool list | `pools.html` |
| Pool details and entry summary | `pool.html#<poolId>` |
| Ticket builder → review → confirmation | `ticket.html#<poolId>` |
| Ticket history and detail | `tickets.html`, `tickets.html#<ticketId>` |
| Live pool status and leaderboard | `leaderboard.html#<poolId>` |
| Results and payout breakdown | `results.html#<poolId>` |
| Simulated wallet and ledger | `wallet.html` |
| Create / join private group | `groups.html#create`, `groups.html#join` |
| Group page, members, invites, log | `group.html#<groupId>` |
| Invite link | `join.html#<CODE>` |
| Create private pool | `create-pool.html#<groupId>` |
| Notifications | `notifications.html` |
| Help, rules, fees, privacy, responsible play | `help.html` |
| Admin dashboard (role-gated) | `admin.html` |

## Changing the brand

* Name, tagline, logo path: `js/config.js` → `brand`.
* Colours and fonts: the `BRAND` block at the top of `css/app.css`.
* Logo: `assets/logo-mark.svg` (icon) and `assets/logo-full.svg` (from the supplied TATU logo).
* Page titles: the `<title>` of each HTML file.

## Configurable rules (MVP defaults)

All in `js/config.js`. Items marked `[DECISION]` there need a business or regulatory decision.

| Setting | Default |
|---|---|
| `rules.platformFeeBps` | `0`: no fee from the pot; winners get the whole pot |
| `rules.withdrawalFeeBps` | `1000`: 10% deducted from each withdrawal (shown in the rules and on the withdrawal screen) |
| `rules.minFixturesPerPool` | `20` matches per pool, public or private |
| `rules.maxTicketsPerPool` | `1` |
| `rules.lockLeadMinutes` | `0`: pools lock when the first included match kicks off |
| `rules.outcomeBasis` | `regular_time`: 90 minutes + stoppage; no extra time or penalties |
| `rules.voidPolicy` | `exclude`: postponed/abandoned/cancelled fixtures don't score; tickets never change |
| `rules.refundIfAllVoid` | `true`: if every fixture in a pool is void, entries are credited back |
| `rules.remainderPolicy` | `platform`: indivisible shillings after a tie split go to the platform rounding account (shown on results) |
| `rules.requireResultConfirmation` | `true` |
| `rules.minAge` | `18` |
| `publicEntryLevels` | UGX 1,000 / 2,000 / 5,000 / 10,000 / 20,000 / 50,000, each its own pool |
| `publicPoolMatchCaps` | `{ 20000: 10, 50000: 5 }`: the admin chooses up to 10 matches for UGX 20,000 public pools and up to 5 for UGX 50,000; the feed doesn't create these two levels (database setting `public_match_caps`) |
| `privatePoolFee` | UGX 500 – 200,000 in steps of 500 |
| `realMoneyEnabled` | `false` |

Each pool copies the rules when it's created, so a later config change never alters an existing pool.

## How it's built

* `js/engine.js` — pure rules engine (scoring, ranking, fee, tie split, lock, status, settlement). Runs in
  the browser for the demo and unchanged in Node on the server.
* `js/store.js` — the simulated server: validation, permissions, double-entry ledger, audit log,
  notifications, and the sample-data seed. Every `WP.api.*` function maps to a production endpoint.
* `js/ui.js` — formatting (UGX, East Africa Time), layout shell and components.
* `js/pages/*.js` — one file per screen.
* `server/` — football data sync (`sync.mjs`, `providers/football-data.mjs`, plus an API-Football adapter) and a small static server (`serve.mjs`).
* `js/integrations/` — disabled payment adapter and football-data notes.
* `db/schema.sql` — production PostgreSQL schema.

See `docs/ARCHITECTURE.md` for the path to production and `docs/INTEGRATIONS.md` for where football
data and an approved payment provider plug in.
