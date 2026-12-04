# Architecture and path to production

## Demo vs production

The demo keeps all state in the browser (`localStorage`, falling back to `sessionStorage`) so it runs
anywhere without accounts. **That is only acceptable because nothing is real.** In production:

| Concern | Demo | Production |
|---|---|---|
| Scoring and payouts | `js/engine.js` in the page | Same module on the server; the browser only displays results |
| Data | browser storage | PostgreSQL, `db/schema.sql` |
| API | `WP.api.*` in `js/store.js` | HTTPS JSON API with the same operations, role checks on every call |
| Auth | contact lookup, no password stored | Phone OTP / email with a managed identity provider, sessions in HTTP-only cookies |
| Secrets | none | Server secret manager only; nothing sensitive in client code |
| Clock | `Date.now()` + demo offset | Server time only; lock enforced in the API and a DB trigger |

## Integrity rules (already modelled in the demo)

* Money is whole UGX (`BIGINT`), never floating point. `potBreakdown` rejects non-integers.
* Balances are never stored. They are the sum of ledger rows; every transaction is double-entry and
  sums to zero (user, pool, platform and demo-issuer accounts).
* One ticket per user per pool (`UNIQUE (pool_id, user_id)` + API check).
* No ticket edits after lock (API check + `predictions_lock` trigger). Edits before lock keep a revision.
* Results are entered with source and time, then confirmed by an admin. Settlement refuses unconfirmed results.
* Settled pools are read-only. The only change path is **Correct result**: it reverses the settlement in the
  ledger, records the reason in the audit log and settlement history, and requires re-confirmation and re-settlement.
* Private pools are visible only to approved members (API check + row-level security policy).
* Group owners can't edit predictions, scores or results, and every group/pool setting change is logged.
* Admin actions are role-checked and written to an append-only audit log.
* Input is validated server-side (names, phone/email, fees, picks); all rendered text is escaped.

## Suggested production stack

Any stack works. A straightforward one: Node (TypeScript) API reusing `engine.js`, PostgreSQL,
a job runner for lock/notification/settlement jobs, and this front end served as static files talking to the API.

## Open decisions (defaults in brackets)

Licensing model and regulator approval · tax on fees and prizes [prize shown before deductions] ·
minimum age and verification method [18, self-declared in demo] · remainder after tie split [platform] ·
refund policy for void fixtures [exclude; refund only if all void] · private pool fee limits [UGX 500–200,000] ·
data provider · payment provider · data protection registration.
