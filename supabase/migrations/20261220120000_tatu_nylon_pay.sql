-- Real-money deposits and withdrawals through Nylon Pay (mobile money, UGX).
--
-- Stays OFF until settings.real_money_enabled is set to true by hand, AND the
-- server has PAYMENTS_PROVIDER=nylonpay with its Nylon Pay keys. Turn it on only
-- once TATU is licensed for real-money play in Uganda.
--
-- Money flow in the ledger:
--   'payments' is the clearing account for money held at Nylon Pay.
--   Deposit confirmed:   payments -> user               (kind 'deposit')
--   Withdrawal requested: user -> payments (net)        (kind 'withdrawal')
--                         user -> platform (fee)        (kind 'withdrawal_fee')
--   Withdrawal failed:   both legs go back to the user  (kind 'reversal')
-- A withdrawal is taken from the balance as soon as it is requested, so the
-- same money can't be spent while the payout is on its way.

ALTER TYPE public.ledger_kind ADD VALUE IF NOT EXISTS 'deposit';

ALTER TABLE public.ledger_entries DROP CONSTRAINT IF EXISTS ledger_entries_account_check;
ALTER TABLE public.ledger_entries ADD CONSTRAINT ledger_entries_account_check
  CHECK (account ~ '^(user:|pool:)[0-9a-f-]{36}$' OR account IN ('platform', 'demo-issuer', 'payments'));

CREATE TABLE public.payment_requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(), -- sent to Nylon Pay as the reference
  user_id         UUID NOT NULL REFERENCES public.profiles(id),
  direction       TEXT NOT NULL CHECK (direction IN ('deposit', 'withdrawal')),
  provider        TEXT NOT NULL DEFAULT 'nylonpay',
  amount_ugx      BIGINT NOT NULL CHECK (amount_ugx > 0),  -- deposit: amount collected; withdrawal: taken from balance
  fee_ugx         BIGINT NOT NULL DEFAULT 0 CHECK (fee_ugx >= 0),
  payout_ugx      BIGINT NOT NULL DEFAULT 0 CHECK (payout_ugx >= 0), -- withdrawal: amount sent to the phone
  phone_e164      TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'processing', 'on_hold', 'successful', 'failed', 'cancelled')),
  provider_txn_id TEXT,
  failure_reason  TEXT,
  mode            TEXT CHECK (mode IS NULL OR mode IN ('live', 'test')),
  txn_id          UUID,  -- ledger transaction posted for it
  needs_review    BOOLEAN NOT NULL DEFAULT false, -- held by TATU for an admin; status updates no longer apply
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX payment_requests_user_idx ON public.payment_requests (user_id, created_at DESC);
CREATE INDEX payment_requests_open_idx ON public.payment_requests (status) WHERE status IN ('pending', 'processing', 'on_hold');
ALTER TABLE public.payment_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_requests FROM anon, authenticated;

INSERT INTO public.settings (key, value) VALUES
  ('min_deposit', '1000'),
  ('min_withdrawal', '5000'),
  ('max_deposit', '5000000')
ON CONFLICT (key) DO NOTHING;

CREATE FUNCTION public.real_money_on() RETURNS BOOLEAN
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce((SELECT value = 'true'::jsonb FROM public.settings WHERE key = 'real_money_enabled'), false)
$$;

CREATE FUNCTION public.payment_json(r public.payment_requests) RETURNS JSONB
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', r.id, 'direction', r.direction, 'amount', r.amount_ugx, 'fee', r.fee_ugx, 'payout', r.payout_ugx,
    'phone', r.phone_e164, 'status', r.status, 'failure_reason', r.failure_reason, 'needs_review', r.needs_review, 'created_at', r.created_at, 'updated_at', r.updated_at)
$$;

-- Records a deposit request. Nothing is credited until Nylon Pay confirms it.
CREATE FUNCTION public.api_payment_start_deposit(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); pr public.profiles; amt BIGINT; r public.payment_requests;
BEGIN
  IF NOT public.real_money_on() THEN PERFORM public.fail('Deposits are not available yet'); END IF;
  pr := public.active_player(uid);
  IF pr.break_until IS NOT NULL AND pr.break_until > now() THEN PERFORM public.fail('You are on a break from TATU until ' || to_char(pr.break_until AT TIME ZONE 'Africa/Kampala', 'DD Mon YYYY')); END IF;
  amt := (p ->> 'amount')::BIGINT;
  IF amt IS NULL OR amt < public.setting_int('min_deposit') THEN PERFORM public.fail('The smallest deposit is UGX ' || to_char(public.setting_int('min_deposit'), 'FM999,999,999')); END IF;
  IF amt > public.setting_int('max_deposit') THEN PERFORM public.fail('The largest deposit is UGX ' || to_char(public.setting_int('max_deposit'), 'FM999,999,999')); END IF;
  IF EXISTS (SELECT 1 FROM public.payment_requests WHERE user_id = uid AND direction = 'deposit' AND status IN ('pending', 'processing')
             AND created_at > now() - interval '5 minutes') THEN
    PERFORM public.fail('You already have a deposit waiting for your PIN. Finish or cancel it on your phone first.');
  END IF;
  INSERT INTO public.payment_requests (user_id, direction, amount_ugx, phone_e164)
  VALUES (uid, 'deposit', amt, pr.phone_e164) RETURNING * INTO r;
  PERFORM public.audit(uid, 'wallet.deposit_requested', r.id::TEXT, jsonb_build_object('amount', amt));
  RETURN public.payment_json(r) || jsonb_build_object('full_name', pr.full_name);
END $$;

-- Takes a withdrawal from the balance straight away and records the payout to send.
-- Payouts only go to the phone number on the player's account.
CREATE FUNCTION public.api_payment_start_withdrawal(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); pr public.profiles; amt BIGINT; fee BIGINT; txn UUID := gen_random_uuid(); r public.payment_requests;
BEGIN
  IF NOT public.real_money_on() THEN PERFORM public.fail('Withdrawals are not available yet'); END IF;
  pr := public.active_player(uid); -- locks the player, so two withdrawals can't overspend
  amt := (p ->> 'amount')::BIGINT;
  fee := ceil(amt * public.setting_int('withdrawal_fee_bps') / 10000.0)::BIGINT;
  IF amt IS NULL OR amt - fee < public.setting_int('min_withdrawal') THEN
    PERFORM public.fail('The smallest withdrawal you can receive is UGX ' || to_char(public.setting_int('min_withdrawal'), 'FM999,999,999') || ' after the fee');
  END IF;
  IF amt > public.balance_of('user:' || uid) THEN PERFORM public.fail('That is more than your balance'); END IF;
  INSERT INTO public.payment_requests (user_id, direction, amount_ugx, fee_ugx, payout_ugx, phone_e164, txn_id)
  VALUES (uid, 'withdrawal', amt, fee, amt - fee, pr.phone_e164, txn) RETURNING * INTO r;
  PERFORM public.transfer(txn, 'withdrawal', 'user:' || uid, 'payments', amt - fee, NULL, 'Withdrawal to ' || pr.phone_e164);
  PERFORM public.transfer(txn, 'withdrawal_fee', 'user:' || uid, 'platform', fee, NULL, 'Withdrawal fee');
  PERFORM public.audit(uid, 'wallet.withdrawal_requested', r.id::TEXT, jsonb_build_object('amount', amt, 'fee', fee));
  RETURN public.payment_json(r) || jsonb_build_object('full_name', pr.full_name);
END $$;

-- Applies a status from Nylon Pay (webhook, status check, or a refused request).
-- Safe to call any number of times: a request that reached a final state never changes again.
CREATE FUNCTION public.api_payment_update(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.payment_requests; st TEXT := p ->> 'status'; txn UUID; paid BIGINT; hold BOOLEAN := false;
BEGIN
  SELECT * INTO r FROM public.payment_requests WHERE id = public.uid_of(p, 'reference') FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.fail('Payment not found'); END IF;
  IF st IS NULL OR st NOT IN ('pending', 'processing', 'on_hold', 'successful', 'failed', 'cancelled') THEN PERFORM public.fail('Unknown payment status'); END IF;
  IF r.status IN ('successful', 'failed', 'cancelled') OR r.needs_review THEN RETURN public.payment_json(r) || jsonb_build_object('unchanged', true); END IF;

  IF st = 'successful' AND r.direction = 'deposit' THEN
    paid := coalesce(nullif(p ->> 'amount', '')::NUMERIC::BIGINT, r.amount_ugx);
    IF paid <> r.amount_ugx THEN
      -- Never credit a different amount from the one asked for; an admin looks into it.
      st := 'on_hold'; hold := true;
      p := p || jsonb_build_object('failure_reason', 'Amount reported (' || paid || ') differs from amount requested');
    ELSE
      txn := gen_random_uuid();
      PERFORM public.transfer(txn, 'deposit', 'payments', 'user:' || r.user_id, r.amount_ugx, NULL, 'Mobile money deposit');
      PERFORM public.notify(r.user_id, 'Deposit received', 'UGX ' || to_char(r.amount_ugx, 'FM999,999,999') || ' was added to your wallet.', 'wallet.html');
    END IF;
  ELSIF st IN ('failed', 'cancelled') AND r.direction = 'withdrawal' THEN
    txn := gen_random_uuid();
    PERFORM public.transfer(txn, 'reversal', 'payments', 'user:' || r.user_id, r.payout_ugx, NULL, 'Withdrawal not completed: returned');
    PERFORM public.transfer(txn, 'reversal', 'platform', 'user:' || r.user_id, r.fee_ugx, NULL, 'Withdrawal fee returned');
    PERFORM public.notify(r.user_id, 'Withdrawal not completed', 'UGX ' || to_char(r.amount_ugx, 'FM999,999,999') || ' is back in your wallet.', 'wallet.html');
  ELSIF st = 'successful' AND r.direction = 'withdrawal' THEN
    PERFORM public.notify(r.user_id, 'Withdrawal sent', 'UGX ' || to_char(r.payout_ugx, 'FM999,999,999') || ' was sent to ' || r.phone_e164 || '.', 'wallet.html');
  END IF;

  UPDATE public.payment_requests SET
    status = st,
    provider_txn_id = coalesce(nullif(p ->> 'provider_txn_id', ''), provider_txn_id),
    failure_reason = coalesce(left(nullif(p ->> 'failure_reason', ''), 300), failure_reason),
    mode = coalesce(nullif(p ->> 'mode', ''), mode),
    txn_id = coalesce(txn_id, txn),
    needs_review = hold,
    updated_at = now()
  WHERE id = r.id RETURNING * INTO r;
  PERFORM public.audit(NULL, 'payment.' || st, r.id::TEXT, jsonb_build_object('direction', r.direction, 'source', coalesce(p ->> 'source', 'api')));
  RETURN public.payment_json(r);
END $$;

CREATE FUNCTION public.api_payment_get(p JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.payment_requests;
BEGIN
  SELECT * INTO r FROM public.payment_requests WHERE id = public.uid_of(p, 'reference') AND user_id = public.uid_of(p);
  IF NOT FOUND THEN PERFORM public.fail('Payment not found'); END IF;
  RETURN public.payment_json(r);
END $$;

CREATE FUNCTION public.api_payments(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(public.payment_json(r) ORDER BY r.created_at DESC), '[]')
  FROM (SELECT * FROM public.payment_requests WHERE user_id = public.uid_of(p) ORDER BY created_at DESC LIMIT 20) r
$$;

-- Requests still waiting on Nylon Pay, for the scheduled status check.
CREATE FUNCTION public.api_payments_open(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'created_at', r.created_at) ORDER BY r.created_at), '[]') FROM (
    SELECT id, created_at FROM public.payment_requests
    WHERE status IN ('pending', 'processing', 'on_hold') AND NOT needs_review AND created_at < now() - interval '2 minutes' AND created_at > now() - interval '7 days'
    ORDER BY created_at LIMIT 50) r
$$;

-- Wallet now also says whether real money is on and lists recent payments.
CREATE OR REPLACE FUNCTION public.api_wallet(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'balance', public.balance_of('user:' || public.uid_of(p)),
    'withdrawal_fee_bps', public.setting_int('withdrawal_fee_bps'),
    'real_money_enabled', public.real_money_on(),
    'min_deposit', public.setting_int('min_deposit'),
    'min_withdrawal', public.setting_int('min_withdrawal'),
    'payments', public.api_payments(p),
    'entries', coalesce((SELECT jsonb_agg(e ORDER BY e.id DESC) FROM (
      SELECT l.id, l.kind, l.amount_ugx AS amount, l.memo, l.pool_id, l.created_at
      FROM public.ledger_entries l WHERE l.account = 'user:' || public.uid_of(p)
      ORDER BY l.id DESC LIMIT least(coalesce((p ->> 'limit')::INT, 50), 200)) e), '[]'))
$$;

-- Play money can't be added once real money is on.
CREATE OR REPLACE FUNCTION public.api_demo_top_up(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); bal BIGINT; amt BIGINT;
BEGIN
  IF public.real_money_on() THEN PERFORM public.fail('Play money is switched off. Deposit with mobile money instead.'); END IF;
  PERFORM public.active_player(uid);
  bal := public.balance_of('user:' || uid);
  amt := least(public.setting_int('top_up_amount'), public.setting_int('max_balance') - bal);
  IF amt <= 0 THEN PERFORM public.fail('Your simulated balance is already at the demo maximum'); END IF;
  PERFORM public.transfer(gen_random_uuid(), 'demo_credit', 'demo-issuer', 'user:' || uid, amt, NULL, 'Demo top-up: simulated funds');
  PERFORM public.audit(uid, 'wallet.demo_top_up', uid::TEXT, jsonb_build_object('amount', amt));
  RETURN public.api_wallet(p);
END $$;

-- New players get no play money once real money is on.
CREATE OR REPLACE FUNCTION public.api_register(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); dob DATE; base TEXT; h TEXT; n INT := 0; start BIGINT;
BEGIN
  BEGIN dob := (p ->> 'date_of_birth')::DATE; EXCEPTION WHEN others THEN PERFORM public.fail('Enter a valid date of birth'); END;
  IF dob IS NULL OR dob > (now() AT TIME ZONE 'Africa/Kampala')::DATE - make_interval(years => public.setting_int('min_age')::INT) THEN
    PERFORM public.fail('You must be ' || public.setting_int('min_age') || ' or older to open an account');
  END IF;
  IF dob < DATE '1900-01-01' THEN PERFORM public.fail('Enter a valid date of birth'); END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE phone_e164 = p ->> 'phone') THEN PERFORM public.fail('An account with this phone number already exists'); END IF;

  base := left(regexp_replace(lower(coalesce(p ->> 'full_name', '')), '[^a-z0-9]+', '', 'g'), 14);
  IF length(base) < 3 THEN base := 'player'; END IF;
  h := base;
  WHILE EXISTS (SELECT 1 FROM public.profiles WHERE handle = h) LOOP
    n := n + 1; h := base || (100 + floor(random() * 9900))::INT;
    IF n > 20 THEN h := 'p' || substr(replace(uid::TEXT, '-', ''), 1, 12); EXIT; END IF;
  END LOOP;

  INSERT INTO public.profiles (id, full_name, phone_e164, date_of_birth, district, email, handle)
  VALUES (uid, btrim(p ->> 'full_name'), p ->> 'phone', dob, nullif(btrim(p ->> 'district'), ''), nullif(btrim(p ->> 'email'), ''), h);

  IF public.real_money_on() THEN
    PERFORM public.notify(uid, 'Welcome to TATU', 'Deposit with mobile money from your wallet to enter a pool.', 'wallet.html');
  ELSE
    start := public.setting_int('starting_balance');
    PERFORM public.transfer(gen_random_uuid(), 'demo_credit', 'demo-issuer', 'user:' || uid, start, NULL, 'Welcome: simulated funds');
    PERFORM public.notify(uid, 'Welcome to TATU', 'Your account has ' || start || ' UGX in simulated funds to play with.', 'pools.html');
  END IF;
  PERFORM public.audit(uid, 'user.register', uid::TEXT);
  RETURN public.api_me(jsonb_build_object('user_id', uid));
END $$;

-- Go-live step, run once by hand in the SQL editor BEFORE setting real_money_enabled to true:
--   SELECT public.reset_play_money();
-- Returns every player's play-money balance to the demo issuer, so no simulated money can be
-- withdrawn as cash. Refund or settle open pools first; it refuses while any pool holds money.
CREATE FUNCTION public.reset_play_money() RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a RECORD; txn UUID := gen_random_uuid(); n INT := 0;
BEGIN
  IF public.real_money_on() THEN PERFORM public.fail('Real money is already on: play money can only be cleared before switching it on'); END IF;
  IF EXISTS (SELECT 1 FROM public.account_balances WHERE account LIKE 'pool:%' AND balance_ugx <> 0) THEN
    PERFORM public.fail('Some pools still hold entries. Settle or refund them first.');
  END IF;
  FOR a IN SELECT account, balance_ugx FROM public.account_balances WHERE account LIKE 'user:%' AND balance_ugx <> 0 LOOP
    IF a.balance_ugx > 0 THEN PERFORM public.transfer(txn, 'reversal', a.account, 'demo-issuer', a.balance_ugx, NULL, 'Play money cleared before real money');
    ELSE PERFORM public.transfer(txn, 'reversal', 'demo-issuer', a.account, -a.balance_ugx, NULL, 'Play money cleared before real money'); END IF;
    n := n + 1;
  END LOOP;
  PERFORM public.audit(NULL, 'wallet.reset_play_money', NULL, jsonb_build_object('accounts', n));
  RETURN n;
END $$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['api_payment_start_deposit', 'api_payment_start_withdrawal', 'api_payment_update', 'api_payment_get',
                           'api_payments', 'api_payments_open', 'api_wallet', 'api_demo_top_up', 'api_register'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%I(JSONB) FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(JSONB) TO service_role', f);
  END LOOP;
  REVOKE ALL ON FUNCTION public.reset_play_money() FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON FUNCTION public.real_money_on() FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON FUNCTION public.payment_json(public.payment_requests) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.real_money_on() TO service_role;
  GRANT EXECUTE ON FUNCTION public.payment_json(public.payment_requests) TO service_role;
END $$;
