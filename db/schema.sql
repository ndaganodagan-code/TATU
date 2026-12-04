-- TATU: production database schema (PostgreSQL 15+).
-- The browser demo mirrors these tables in js/store.js. Money is BIGINT UGX,
-- never floating point.
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto; Balances are derived from ledger_entries only.

CREATE TYPE user_role       AS ENUM ('user', 'admin', 'support');
CREATE TYPE account_status  AS ENUM ('active', 'suspended', 'closed');
CREATE TYPE pick_outcome    AS ENUM ('H', 'D', 'A');
CREATE TYPE fixture_status  AS ENUM ('scheduled', 'live', 'final', 'postponed', 'abandoned', 'cancelled');
CREATE TYPE pool_type       AS ENUM ('public', 'private');
CREATE TYPE member_status   AS ENUM ('pending', 'member', 'removed');
CREATE TYPE ledger_type     AS ENUM ('demo_credit', 'demo_reset', 'deposit', 'entry', 'settlement', 'refund', 'reversal', 'withdrawal');

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164    TEXT UNIQUE,                       -- +2567XXXXXXXX
  email         CITEXT UNIQUE,
  display_name  TEXT NOT NULL CHECK (length(display_name) BETWEEN 2 AND 40),
  handle        TEXT UNIQUE NOT NULL CHECK (handle ~ '^[a-z0-9_]{3,20}$'),
  role          user_role NOT NULL DEFAULT 'user',
  status        account_status NOT NULL DEFAULT 'active',
  age_confirmed_at TIMESTAMPTZ NOT NULL,
  age_verified_at  TIMESTAMPTZ,                    -- KYC, required before real money
  weekly_limit_ugx BIGINT NOT NULL DEFAULT 0 CHECK (weekly_limit_ugx >= 0),
  break_until   TIMESTAMPTZ,
  notify_results BOOLEAN NOT NULL DEFAULT true,
  notify_closing BOOLEAN NOT NULL DEFAULT true,
  is_sample     BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (phone_e164 IS NOT NULL OR email IS NOT NULL)
);
-- Auth secrets live in the identity provider (OTP / hashed passwords), never here in plain text.

CREATE TABLE groups (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      UUID NOT NULL REFERENCES users(id),
  name          TEXT NOT NULL CHECK (length(name) BETWEEN 3 AND 40),
  description   TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 160),
  initials      TEXT NOT NULL CHECK (length(initials) BETWEEN 1 AND 3),
  color_hex     TEXT NOT NULL DEFAULT '#78D9BD',
  image_url     TEXT,
  invite_code   TEXT UNIQUE NOT NULL,
  approval_required BOOLEAN NOT NULL DEFAULT true,
  suspended_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE group_members (
  group_id   UUID REFERENCES groups(id),
  user_id    UUID REFERENCES users(id),
  role       TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  status     member_status NOT NULL DEFAULT 'pending',
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE game_weeks (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number     INT UNIQUE NOT NULL,
  name       TEXT NOT NULL,
  starts_at  TIMESTAMPTZ NOT NULL,
  ends_at    TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
  published  BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE fixtures (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  game_week_id UUID NOT NULL REFERENCES game_weeks(id),
  home_team    TEXT NOT NULL,
  away_team    TEXT NOT NULL CHECK (away_team <> home_team),
  venue        TEXT,
  kickoff_at   TIMESTAMPTZ NOT NULL,
  status       fixture_status NOT NULL DEFAULT 'scheduled',
  status_note  TEXT,
  published    BOOLEAN NOT NULL DEFAULT false,
  suspended    BOOLEAN NOT NULL DEFAULT false,
  source       TEXT NOT NULL,                     -- 'manual' or provider name
  provider_ref TEXT
);

-- One row per result version; the current one has superseded_at IS NULL.
CREATE TABLE fixture_results (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fixture_id    UUID NOT NULL REFERENCES fixtures(id),
  home_goals    SMALLINT NOT NULL CHECK (home_goals >= 0),   -- after 90' + stoppage
  away_goals    SMALLINT NOT NULL CHECK (away_goals >= 0),
  source        TEXT NOT NULL,
  entered_by    UUID REFERENCES users(id),
  entered_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_by  UUID REFERENCES users(id),
  confirmed_at  TIMESTAMPTZ,
  superseded_at TIMESTAMPTZ,
  correction_reason TEXT
);
CREATE UNIQUE INDEX one_current_result ON fixture_results (fixture_id) WHERE superseded_at IS NULL;

CREATE TABLE pools (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type          pool_type NOT NULL,
  group_id      UUID REFERENCES groups(id),
  game_week_id  UUID NOT NULL REFERENCES game_weeks(id),
  name          TEXT NOT NULL,
  entry_fee_ugx BIGINT NOT NULL CHECK (entry_fee_ugx > 0),
  subset_label  TEXT,
  lock_at       TIMESTAMPTZ NOT NULL,
  -- Frozen copy of the rules at creation: fee bps, max tickets, lock lead,
  -- outcome basis, void policy, refund rule, remainder policy.
  rules         JSONB NOT NULL,
  suspended_at  TIMESTAMPTZ,
  suspend_reason TEXT,
  created_by    UUID NOT NULL REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((type = 'private') = (group_id IS NOT NULL))
);

CREATE TABLE pool_fixtures (
  pool_id    UUID REFERENCES pools(id),
  fixture_id UUID REFERENCES fixtures(id),
  PRIMARY KEY (pool_id, fixture_id)
);

-- A ticket is the pool entry. One per user per pool in the MVP.
CREATE TABLE tickets (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_id     UUID NOT NULL REFERENCES pools(id),
  user_id     UUID NOT NULL REFERENCES users(id),
  entry_txn   UUID NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  refunded_at TIMESTAMPTZ,
  UNIQUE (pool_id, user_id)          -- relax to a count check when maxTicketsPerPool > 1
);

CREATE TABLE predictions (
  ticket_id  UUID REFERENCES tickets(id),
  fixture_id UUID REFERENCES fixtures(id),
  pick       pick_outcome NOT NULL,
  PRIMARY KEY (ticket_id, fixture_id)
);

CREATE TABLE ticket_revisions (            -- history of edits made before lock
  id         BIGSERIAL PRIMARY KEY,
  ticket_id  UUID NOT NULL REFERENCES tickets(id),
  picks      JSONB NOT NULL,
  replaced_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Block prediction changes after lock (defence in depth; the API checks too).
CREATE FUNCTION forbid_after_lock() RETURNS trigger AS $$
BEGIN
  IF now() >= (SELECT p.lock_at FROM pools p JOIN tickets t ON t.pool_id = p.id
               WHERE t.id = COALESCE(NEW.ticket_id, OLD.ticket_id)) THEN
    RAISE EXCEPTION 'Pool is locked: predictions are read-only';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$ LANGUAGE plpgsql;
CREATE TRIGGER predictions_lock BEFORE INSERT OR UPDATE OR DELETE ON predictions
  FOR EACH ROW EXECUTE FUNCTION forbid_after_lock();

CREATE TABLE settlements (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_id       UUID NOT NULL REFERENCES pools(id),
  type          TEXT NOT NULL CHECK (type IN ('payout', 'refund')),
  entries       INT NOT NULL,
  pot_ugx       BIGINT NOT NULL,
  fee_ugx       BIGINT NOT NULL,
  prize_ugx     BIGINT NOT NULL,
  top_score     INT,
  winners       INT NOT NULL,
  share_ugx     BIGINT NOT NULL,
  remainder_ugx BIGINT NOT NULL,
  settled_by    UUID NOT NULL REFERENCES users(id),
  settled_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  reversed_at   TIMESTAMPTZ,
  reversed_by   UUID REFERENCES users(id),
  reversal_reason TEXT,
  CHECK (fee_ugx + prize_ugx = pot_ugx)
);
CREATE UNIQUE INDEX one_live_settlement ON settlements (pool_id) WHERE reversed_at IS NULL;

CREATE TABLE settlement_lines (
  settlement_id UUID REFERENCES settlements(id),
  ticket_id     UUID REFERENCES tickets(id),
  correct       INT NOT NULL,
  rank          INT NOT NULL,
  payout_ugx    BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (settlement_id, ticket_id)
);

-- Double-entry ledger. Accounts: 'user:<id>', 'pool:<id>', 'platform', 'demo-issuer'.
-- Every txn's rows sum to zero. Balances are SUM(amount) per account.
CREATE TABLE ledger_entries (
  id         BIGSERIAL PRIMARY KEY,
  txn_id     UUID NOT NULL,
  type       ledger_type NOT NULL,
  account    TEXT NOT NULL,
  amount_ugx BIGINT NOT NULL,                     -- signed, whole shillings
  pool_id    UUID REFERENCES pools(id),
  ticket_id  UUID REFERENCES tickets(id),
  memo       TEXT NOT NULL DEFAULT '',
  is_simulated BOOLEAN NOT NULL DEFAULT true,     -- false only once real money is licensed
  provider_ref TEXT,                              -- payment provider id; never card data
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ON ledger_entries (account);
CREATE FUNCTION assert_txn_balanced() RETURNS trigger AS $$
BEGIN
  IF (SELECT SUM(amount_ugx) FROM ledger_entries WHERE txn_id = NEW.txn_id) <> 0 THEN
    RAISE EXCEPTION 'Ledger transaction % does not balance', NEW.txn_id;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER ledger_balanced AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_txn_balanced();
REVOKE UPDATE, DELETE ON ledger_entries FROM PUBLIC;  -- append-only

CREATE VIEW account_balances AS
  SELECT account, SUM(amount_ugx) AS balance_ugx FROM ledger_entries GROUP BY account;

CREATE TABLE notifications (
  id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id  UUID NOT NULL REFERENCES users(id),
  title    TEXT NOT NULL,
  body     TEXT NOT NULL,
  link     TEXT,
  read_at  TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE reports (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES users(id),
  target_type TEXT NOT NULL CHECK (target_type IN ('group', 'pool', 'user')),
  target_id   UUID NOT NULL,
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'actioned')),
  resolved_by UUID REFERENCES users(id),
  resolved_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE group_log (                       -- auditable pool / group settings history
  id       BIGSERIAL PRIMARY KEY,
  group_id UUID NOT NULL REFERENCES groups(id),
  actor_id UUID NOT NULL REFERENCES users(id),
  action   TEXT NOT NULL,
  details  JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (                       -- append-only
  id        BIGSERIAL PRIMARY KEY,
  actor_id  UUID REFERENCES users(id),
  action    TEXT NOT NULL,
  target    TEXT NOT NULL,
  details   JSONB NOT NULL DEFAULT '{}',
  ip_hash   TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE UPDATE, DELETE ON audit_log, group_log FROM PUBLIC;

-- Row-level security: private group data is visible to members only.
ALTER TABLE pools ENABLE ROW LEVEL SECURITY;
CREATE POLICY pools_visibility ON pools FOR SELECT USING (
  type = 'public'
  OR EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = pools.group_id
             AND m.user_id = current_setting('app.user_id')::uuid AND m.status = 'member')
  OR current_setting('app.role', true) = 'admin'
);
