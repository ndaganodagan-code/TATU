-- TATU core schema for Supabase (PostgreSQL 15+).
--
-- Design
--   * Accounts live in Supabase Auth (auth.users). Each player has one row in
--     public.profiles with their name, phone number and date of birth.
--   * The Node API (server/api) is the only writer. It calls the api_* functions
--     below with the service-role key, so every money movement happens inside one
--     database transaction. Browsers never get write access.
--   * Row Level Security lets a signed-in browser read its own data directly if
--     you ever want that (profile, tickets, wallet), and nothing else.
--   * Money is BIGINT UGX. Balances are derived from a double-entry ledger whose
--     transactions must sum to zero (checked by a deferred constraint trigger).
--   * Simulated funds only. Real deposits, withdrawals and cash prizes are off.

-- ---------------------------------------------------------------- types
CREATE TYPE public.user_role      AS ENUM ('user', 'admin', 'support');
CREATE TYPE public.account_status AS ENUM ('active', 'suspended', 'closed');
CREATE TYPE public.pick_outcome   AS ENUM ('H', 'D', 'A');
CREATE TYPE public.fixture_status AS ENUM ('scheduled', 'live', 'final', 'postponed', 'abandoned', 'cancelled');
CREATE TYPE public.pool_kind      AS ENUM ('public', 'private');
CREATE TYPE public.member_status  AS ENUM ('pending', 'member', 'removed');
CREATE TYPE public.ledger_kind    AS ENUM ('demo_credit', 'entry', 'entry_refund', 'prize', 'remainder', 'reversal', 'withdrawal', 'withdrawal_fee');

-- ---------------------------------------------------------------- settings
CREATE TABLE public.settings (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL
);
INSERT INTO public.settings (key, value) VALUES
  ('starting_balance',   '100000'),
  ('top_up_amount',      '50000'),
  ('max_balance',        '500000'),
  ('min_fixtures',       '20'),
  ('lock_lead_minutes',  '5'),
  ('platform_fee_bps',   '0'),
  ('withdrawal_fee_bps', '1000'),
  ('min_age',            '18'),
  ('entry_levels',       '[1000, 2000, 5000, 10000, 20000, 50000]'),
  ('private_fee',        '{"min": 500, "max": 200000, "step": 500}'),
  ('real_money_enabled', 'false');

CREATE FUNCTION public.setting_int(k TEXT) RETURNS BIGINT
LANGUAGE sql STABLE SET search_path = public AS $$ SELECT (value #>> '{}')::BIGINT FROM public.settings WHERE key = k $$;

-- ---------------------------------------------------------------- people
CREATE TABLE public.profiles (
  id                UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name         TEXT NOT NULL CHECK (length(btrim(full_name)) BETWEEN 2 AND 60),
  phone_e164        TEXT NOT NULL UNIQUE CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  date_of_birth     DATE NOT NULL,
  district          TEXT CHECK (district IS NULL OR length(district) <= 60),
  email             TEXT CHECK (email IS NULL OR email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  handle            TEXT NOT NULL UNIQUE CHECK (handle ~ '^[a-z0-9_]{3,20}$'),
  role              public.user_role NOT NULL DEFAULT 'user',
  status            public.account_status NOT NULL DEFAULT 'active',
  terms_accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  weekly_limit_ugx  BIGINT NOT NULL DEFAULT 0 CHECK (weekly_limit_ugx >= 0),
  break_until       TIMESTAMPTZ,
  notify_results    BOOLEAN NOT NULL DEFAULT true,
  notify_closing    BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX profiles_email_key ON public.profiles (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE public.groups (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id          UUID NOT NULL REFERENCES public.profiles(id),
  name              TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 3 AND 40),
  description       TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 160),
  color_hex         TEXT NOT NULL DEFAULT '#78D9BD' CHECK (color_hex ~ '^#[0-9A-Fa-f]{6}$'),
  invite_code       TEXT NOT NULL UNIQUE CHECK (invite_code ~ '^[A-Z0-9]{6}$'),
  approval_required BOOLEAN NOT NULL DEFAULT false,
  suspended_at      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.group_members (
  group_id  UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role      TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  status    public.member_status NOT NULL DEFAULT 'member',
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

-- ---------------------------------------------------------------- football
-- Game weeks run Tuesday 00:00 to Monday 23:59 EAT. Ids look like w20261201.
CREATE TABLE public.game_weeks (
  id        TEXT PRIMARY KEY CHECK (id ~ '^w[0-9]{8}$'),
  name      TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at   TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at)
);

CREATE TABLE public.fixtures (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  game_week_id        TEXT NOT NULL REFERENCES public.game_weeks(id),
  provider            TEXT NOT NULL DEFAULT 'manual',
  provider_ref        TEXT UNIQUE,
  competition         TEXT NOT NULL DEFAULT '',
  home_team           TEXT NOT NULL,
  away_team           TEXT NOT NULL CHECK (away_team <> home_team),
  venue               TEXT NOT NULL DEFAULT '',
  kickoff_at          TIMESTAMPTZ NOT NULL,
  status              public.fixture_status NOT NULL DEFAULT 'scheduled',
  status_note         TEXT NOT NULL DEFAULT '',
  live_home           SMALLINT, live_away SMALLINT, live_minute SMALLINT,
  -- Result after 90 minutes plus stoppage time. Extra time and penalties never count.
  home_goals          SMALLINT CHECK (home_goals >= 0),
  away_goals          SMALLINT CHECK (away_goals >= 0),
  result_source       TEXT,
  result_confirmed_at TIMESTAMPTZ,
  result_confirmed_by UUID REFERENCES public.profiles(id),
  provider_mismatch   BOOLEAN NOT NULL DEFAULT false,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((home_goals IS NULL) = (away_goals IS NULL))
);
CREATE INDEX fixtures_week_idx ON public.fixtures (game_week_id, kickoff_at);

CREATE FUNCTION public.fixture_is_void(s public.fixture_status) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $$ SELECT s IN ('postponed', 'abandoned', 'cancelled') $$;

CREATE FUNCTION public.fixture_outcome(h SMALLINT, a SMALLINT) RETURNS public.pick_outcome
LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN h IS NULL THEN NULL WHEN h > a THEN 'H' WHEN h < a THEN 'A' ELSE 'D' END::public.pick_outcome $$;

-- ---------------------------------------------------------------- pools
CREATE TABLE public.pools (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  game_week_id  TEXT NOT NULL REFERENCES public.game_weeks(id),
  kind          public.pool_kind NOT NULL,
  group_id      UUID REFERENCES public.groups(id),
  name          TEXT NOT NULL,
  entry_fee_ugx BIGINT NOT NULL CHECK (entry_fee_ugx > 0),
  created_by    UUID REFERENCES public.profiles(id),
  suspended_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((kind = 'private') = (group_id IS NOT NULL))
);
-- One public pool per entry level per week.
CREATE UNIQUE INDEX pools_public_level_key ON public.pools (game_week_id, entry_fee_ugx) WHERE kind = 'public';

CREATE TABLE public.pool_fixtures (
  pool_id    UUID NOT NULL REFERENCES public.pools(id) ON DELETE CASCADE,
  fixture_id BIGINT NOT NULL REFERENCES public.fixtures(id),
  PRIMARY KEY (pool_id, fixture_id)
);

CREATE TABLE public.settlements (
  pool_id            UUID PRIMARY KEY REFERENCES public.pools(id),
  kind               TEXT NOT NULL CHECK (kind IN ('payout', 'refund')),
  entries            INT NOT NULL,
  pot_ugx            BIGINT NOT NULL,
  platform_fee_ugx   BIGINT NOT NULL,
  prize_ugx          BIGINT NOT NULL,
  top_score          INT,
  winners            INT NOT NULL,
  share_ugx          BIGINT NOT NULL,
  remainder_ugx      BIGINT NOT NULL,
  counting_fixtures  INT NOT NULL,
  settled_by         UUID REFERENCES public.profiles(id),
  settled_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  txn_id             UUID NOT NULL
);

CREATE TABLE public.tickets (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_id     UUID NOT NULL REFERENCES public.pools(id),
  user_id     UUID NOT NULL REFERENCES public.profiles(id),
  correct     INT,
  rank        INT,
  prize_ugx   BIGINT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (pool_id, user_id)   -- one ticket per pool
);

CREATE TABLE public.predictions (
  ticket_id  UUID NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  fixture_id BIGINT NOT NULL REFERENCES public.fixtures(id),
  pick       public.pick_outcome NOT NULL,
  PRIMARY KEY (ticket_id, fixture_id)
);

-- ---------------------------------------------------------------- ledger
-- Accounts: 'user:<uuid>', 'pool:<uuid>', 'platform', 'demo-issuer'.
CREATE TABLE public.ledger_entries (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  txn_id     UUID NOT NULL,
  account    TEXT NOT NULL CHECK (account ~ '^(user:|pool:)[0-9a-f-]{36}$' OR account IN ('platform', 'demo-issuer')),
  amount_ugx BIGINT NOT NULL CHECK (amount_ugx <> 0),
  kind       public.ledger_kind NOT NULL,
  pool_id    UUID REFERENCES public.pools(id),
  memo       TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ledger_account_idx ON public.ledger_entries (account, created_at DESC);
CREATE INDEX ledger_txn_idx ON public.ledger_entries (txn_id);

CREATE FUNCTION public.assert_txn_balanced() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF (SELECT coalesce(sum(amount_ugx), 0) FROM public.ledger_entries WHERE txn_id = NEW.txn_id) <> 0 THEN
    RAISE EXCEPTION 'Ledger transaction % does not balance', NEW.txn_id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ledger_balanced AFTER INSERT ON public.ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.assert_txn_balanced();

CREATE FUNCTION public.forbid_change() RETURNS TRIGGER
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is append-only: post a correcting entry instead', TG_TABLE_NAME; END $$;
CREATE TRIGGER ledger_no_change BEFORE UPDATE OR DELETE ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.forbid_change();

CREATE VIEW public.account_balances WITH (security_invoker = true) AS
  SELECT account, sum(amount_ugx)::BIGINT AS balance_ugx FROM public.ledger_entries GROUP BY account;

-- ---------------------------------------------------------------- notifications, reports, audit
CREATE TABLE public.notifications (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  link       TEXT,
  read_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON public.notifications (user_id, created_at DESC);

CREATE TABLE public.reports (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reporter_id UUID NOT NULL REFERENCES public.profiles(id),
  target_type TEXT NOT NULL CHECK (target_type IN ('group', 'user', 'pool')),
  target_id   TEXT NOT NULL,
  reason      TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  resolved_at TIMESTAMPTZ,
  resolved_by UUID REFERENCES public.profiles(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.audit_log (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id   UUID,
  action     TEXT NOT NULL,
  target     TEXT,
  detail     JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.forbid_change();
