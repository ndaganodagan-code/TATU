-- TATU game logic, run inside the database so every step is atomic.
-- Every api_* function takes one JSONB argument and returns JSONB. Only the
-- service role (the Node API) may execute them. Errors meant for players are
-- raised with HINT 'tatu' and the API passes their message through.

-- ---------------------------------------------------------------- helpers
CREATE FUNCTION public.fail(msg TEXT) RETURNS VOID
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING MESSAGE = msg, HINT = 'tatu', ERRCODE = 'P0001'; END $$;

CREATE FUNCTION public.audit(actor UUID, act TEXT, tgt TEXT, det JSONB DEFAULT '{}') RETURNS VOID
LANGUAGE sql SET search_path = public AS $$ INSERT INTO public.audit_log (actor_id, action, target, detail) VALUES (actor, act, tgt, det) $$;

CREATE FUNCTION public.notify(uid UUID, ttl TEXT, bdy TEXT, lnk TEXT DEFAULT NULL) RETURNS VOID
LANGUAGE sql SET search_path = public AS $$ INSERT INTO public.notifications (user_id, title, body, link) VALUES (uid, ttl, bdy, lnk) $$;

CREATE FUNCTION public.balance_of(acct TEXT) RETURNS BIGINT
LANGUAGE sql STABLE SET search_path = public AS $$ SELECT coalesce(sum(amount_ugx), 0)::BIGINT FROM public.ledger_entries WHERE account = acct $$;

-- Moves money between two accounts as one balanced transaction leg.
CREATE FUNCTION public.transfer(txn UUID, k public.ledger_kind, from_acct TEXT, to_acct TEXT, amount BIGINT, pool UUID, memo TEXT) RETURNS VOID
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF amount = 0 THEN RETURN; END IF;
  IF amount < 0 THEN RAISE EXCEPTION 'Negative transfer'; END IF;
  INSERT INTO public.ledger_entries (txn_id, account, amount_ugx, kind, pool_id, memo) VALUES
    (txn, from_acct, -amount, k, pool, memo),
    (txn, to_acct,    amount, k, pool, memo);
END $$;

CREATE FUNCTION public.uid_of(p JSONB, k TEXT DEFAULT 'user_id') RETURNS UUID
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  RETURN (p ->> k)::UUID;
EXCEPTION WHEN others THEN PERFORM public.fail('Invalid ' || k); RETURN NULL;
END $$;

-- Loads and locks an active player. Locking the profile row serialises every
-- money movement for that player, so two parallel entries cannot overspend.
CREATE FUNCTION public.active_player(uid UUID) RETURNS public.profiles
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE pr public.profiles;
BEGIN
  SELECT * INTO pr FROM public.profiles WHERE id = uid FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.fail('Account not found'); END IF;
  IF pr.status <> 'active' THEN PERFORM public.fail('This account is ' || pr.status || '. Contact support.'); END IF;
  RETURN pr;
END $$;

CREATE FUNCTION public.require_admin(uid UUID) RETURNS VOID
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = uid AND role = 'admin' AND status = 'active') THEN
    PERFORM public.fail('Admins only');
  END IF;
END $$;

-- Entries close lock_lead_minutes before the first counting kick-off.
CREATE FUNCTION public.pool_lock_at(pid UUID) RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(min(f.kickoff_at) FILTER (WHERE NOT public.fixture_is_void(f.status)), min(f.kickoff_at))
         - make_interval(mins => public.setting_int('lock_lead_minutes')::INT)
  FROM public.pool_fixtures pf JOIN public.fixtures f ON f.id = pf.fixture_id WHERE pf.pool_id = pid
$$;

-- open, closing, closed, live, review, settled, refunded, suspended
CREATE FUNCTION public.pool_state(pid UUID) RETURNS TEXT
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE pl public.pools; s public.settlements; lock_at TIMESTAMPTZ; unresolved INT; started INT;
BEGIN
  SELECT * INTO pl FROM public.pools WHERE id = pid;
  IF pl.suspended_at IS NOT NULL THEN RETURN 'suspended'; END IF;
  SELECT * INTO s FROM public.settlements WHERE pool_id = pid;
  IF FOUND THEN RETURN CASE s.kind WHEN 'refund' THEN 'refunded' ELSE 'settled' END; END IF;
  lock_at := public.pool_lock_at(pid);
  IF now() < lock_at THEN RETURN CASE WHEN lock_at - now() <= interval '3 hours' THEN 'closing' ELSE 'open' END; END IF;
  SELECT count(*) FILTER (WHERE NOT public.fixture_is_void(f.status) AND NOT (f.status = 'final' AND f.result_confirmed_at IS NOT NULL)),
         count(*) FILTER (WHERE f.status IN ('live', 'final') OR f.kickoff_at <= now())
    INTO unresolved, started
  FROM public.pool_fixtures pf JOIN public.fixtures f ON f.id = pf.fixture_id WHERE pf.pool_id = pid;
  IF unresolved = 0 THEN RETURN 'review'; END IF;
  RETURN CASE WHEN started > 0 THEN 'live' ELSE 'closed' END;
END $$;

-- Picks cannot change once a pool locks, whoever tries.
CREATE FUNCTION public.predictions_lock_guard() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE pid UUID;
BEGIN
  SELECT pool_id INTO pid FROM public.tickets WHERE id = coalesce(NEW.ticket_id, OLD.ticket_id);
  IF now() >= public.pool_lock_at(pid) THEN PERFORM public.fail('This pool is locked. Picks can no longer change.'); END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER predictions_lock BEFORE INSERT OR UPDATE OR DELETE ON public.predictions
  FOR EACH ROW EXECUTE FUNCTION public.predictions_lock_guard();

-- Correct picks per ticket. Provisional counts live scores and unconfirmed results (leaderboards only).
CREATE FUNCTION public.ticket_scores(pid UUID, provisional BOOLEAN)
RETURNS TABLE (ticket_id UUID, user_id UUID, correct INT)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT t.id, t.user_id,
    count(*) FILTER (WHERE NOT public.fixture_is_void(f.status) AND pr.pick =
      CASE WHEN f.status = 'final' AND (f.result_confirmed_at IS NOT NULL OR provisional) THEN public.fixture_outcome(f.home_goals, f.away_goals)
           WHEN provisional AND f.status = 'live' THEN public.fixture_outcome(f.live_home, f.live_away) END)::INT
  FROM public.tickets t
  LEFT JOIN public.predictions pr ON pr.ticket_id = t.id
  LEFT JOIN public.fixtures f ON f.id = pr.fixture_id
  WHERE t.pool_id = pid GROUP BY t.id, t.user_id
$$;

CREATE FUNCTION public.pool_json(pid UUID, viewer UUID) RETURNS JSONB
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT jsonb_build_object(
    'id', pl.id, 'name', pl.name, 'kind', pl.kind, 'group_id', pl.group_id, 'game_week_id', pl.game_week_id,
    'entry_fee', pl.entry_fee_ugx, 'state', public.pool_state(pl.id), 'lock_at', public.pool_lock_at(pl.id),
    'fixtures', (SELECT count(*) FROM public.pool_fixtures WHERE pool_id = pl.id),
    'entries', (SELECT count(*) FROM public.tickets WHERE pool_id = pl.id),
    'pot', public.balance_of('pool:' || pl.id) + coalesce((SELECT s.pot_ugx FROM public.settlements s WHERE s.pool_id = pl.id), 0),
    'my_ticket_id', (SELECT id FROM public.tickets WHERE pool_id = pl.id AND user_id = viewer))
  FROM public.pools pl WHERE pl.id = pid
$$;

CREATE FUNCTION public.can_see_pool(pid UUID, viewer UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.pools pl WHERE pl.id = pid AND (pl.kind = 'public'
    OR EXISTS (SELECT 1 FROM public.group_members m WHERE m.group_id = pl.group_id AND m.user_id = viewer AND m.status = 'member')
    OR EXISTS (SELECT 1 FROM public.profiles a WHERE a.id = viewer AND a.role IN ('admin', 'support'))))
$$;

-- ---------------------------------------------------------------- accounts
-- Called by the API right after it creates the Supabase Auth user.
CREATE FUNCTION public.api_register(p JSONB) RETURNS JSONB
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

  start := public.setting_int('starting_balance');
  PERFORM public.transfer(gen_random_uuid(), 'demo_credit', 'demo-issuer', 'user:' || uid, start, NULL, 'Welcome: simulated funds');
  PERFORM public.notify(uid, 'Welcome to TATU', 'Your account has ' || start || ' UGX in simulated funds to play with.', 'pools.html');
  PERFORM public.audit(uid, 'user.register', uid::TEXT);
  RETURN public.api_me(jsonb_build_object('user_id', uid));
END $$;

CREATE FUNCTION public.api_me(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'id', pr.id, 'full_name', pr.full_name, 'phone', pr.phone_e164, 'date_of_birth', pr.date_of_birth,
    'district', pr.district, 'email', pr.email, 'handle', pr.handle, 'role', pr.role, 'status', pr.status,
    'weekly_limit', pr.weekly_limit_ugx, 'break_until', pr.break_until,
    'notify_results', pr.notify_results, 'notify_closing', pr.notify_closing, 'created_at', pr.created_at,
    'balance', public.balance_of('user:' || pr.id),
    'unread', (SELECT count(*) FROM public.notifications n WHERE n.user_id = pr.id AND n.read_at IS NULL))
  FROM public.profiles pr WHERE pr.id = public.uid_of(p)
$$;

CREATE FUNCTION public.api_update_profile(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p);
BEGIN
  PERFORM public.active_player(uid);
  UPDATE public.profiles SET
    full_name      = CASE WHEN p ? 'full_name' THEN btrim(p ->> 'full_name') ELSE full_name END,
    district       = CASE WHEN p ? 'district' THEN nullif(btrim(p ->> 'district'), '') ELSE district END,
    email          = CASE WHEN p ? 'email' THEN nullif(btrim(p ->> 'email'), '') ELSE email END,
    weekly_limit_ugx = CASE WHEN p ? 'weekly_limit' THEN (p ->> 'weekly_limit')::BIGINT ELSE weekly_limit_ugx END,
    notify_results = coalesce((p ->> 'notify_results')::BOOLEAN, notify_results),
    notify_closing = coalesce((p ->> 'notify_closing')::BOOLEAN, notify_closing),
    updated_at = now()
  WHERE id = uid;
  PERFORM public.audit(uid, 'user.update_profile', uid::TEXT, p - 'user_id');
  RETURN public.api_me(p);
END $$;

CREATE FUNCTION public.api_take_break(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); d INT := (p ->> 'days')::INT;
BEGIN
  PERFORM public.active_player(uid);
  IF d IS NULL OR d < 1 OR d > 365 THEN PERFORM public.fail('Choose a break between 1 and 365 days'); END IF;
  UPDATE public.profiles SET break_until = greatest(coalesce(break_until, now()), now()) + make_interval(days => d) WHERE id = uid;
  PERFORM public.audit(uid, 'user.take_break', uid::TEXT, jsonb_build_object('days', d));
  RETURN public.api_me(p);
END $$;

-- ---------------------------------------------------------------- wallet
CREATE FUNCTION public.api_wallet(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'balance', public.balance_of('user:' || public.uid_of(p)),
    'withdrawal_fee_bps', public.setting_int('withdrawal_fee_bps'),
    'real_money_enabled', (SELECT value FROM public.settings WHERE key = 'real_money_enabled'),
    'entries', coalesce((SELECT jsonb_agg(e ORDER BY e.id DESC) FROM (
      SELECT l.id, l.kind, l.amount_ugx AS amount, l.memo, l.pool_id, l.created_at
      FROM public.ledger_entries l WHERE l.account = 'user:' || public.uid_of(p)
      ORDER BY l.id DESC LIMIT least(coalesce((p ->> 'limit')::INT, 50), 200)) e), '[]'))
$$;

CREATE FUNCTION public.api_demo_top_up(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); bal BIGINT; amt BIGINT;
BEGIN
  PERFORM public.active_player(uid);
  bal := public.balance_of('user:' || uid);
  amt := least(public.setting_int('top_up_amount'), public.setting_int('max_balance') - bal);
  IF amt <= 0 THEN PERFORM public.fail('Your simulated balance is already at the demo maximum'); END IF;
  PERFORM public.transfer(gen_random_uuid(), 'demo_credit', 'demo-issuer', 'user:' || uid, amt, NULL, 'Demo top-up: simulated funds');
  PERFORM public.audit(uid, 'wallet.demo_top_up', uid::TEXT, jsonb_build_object('amount', amt));
  RETURN public.api_wallet(p);
END $$;

-- ---------------------------------------------------------------- pools and tickets
CREATE FUNCTION public.api_pools(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(public.pool_json(pl.id, public.uid_of(p)) ORDER BY w.starts_at DESC, pl.kind, pl.entry_fee_ugx), '[]')
  FROM public.pools pl JOIN public.game_weeks w ON w.id = pl.game_week_id
  WHERE public.can_see_pool(pl.id, public.uid_of(p))
    AND (p ->> 'game_week_id' IS NULL OR pl.game_week_id = p ->> 'game_week_id')
    AND (p ->> 'group_id' IS NULL OR pl.group_id = (p ->> 'group_id')::UUID)
    AND w.ends_at > now() - interval '21 days'
$$;

CREATE FUNCTION public.api_pool(p JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); pid UUID := public.uid_of(p, 'pool_id'); locked BOOLEAN; tid UUID;
BEGIN
  IF NOT public.can_see_pool(pid, uid) THEN PERFORM public.fail('Pool not found'); END IF;
  locked := now() >= public.pool_lock_at(pid);
  SELECT id INTO tid FROM public.tickets WHERE pool_id = pid AND user_id = uid;
  RETURN public.pool_json(pid, uid) || jsonb_build_object(
    'matches', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', f.id, 'competition', f.competition, 'home', f.home_team, 'away', f.away_team, 'venue', f.venue,
        'kickoff_at', f.kickoff_at, 'status', f.status, 'status_note', f.status_note,
        'live', CASE WHEN f.status = 'live' THEN jsonb_build_object('home', f.live_home, 'away', f.live_away, 'minute', f.live_minute) END,
        'result', CASE WHEN f.home_goals IS NOT NULL THEN jsonb_build_object('home', f.home_goals, 'away', f.away_goals, 'confirmed', f.result_confirmed_at IS NOT NULL) END,
        'my_pick', (SELECT pick FROM public.predictions WHERE ticket_id = tid AND fixture_id = f.id)
      ) ORDER BY f.kickoff_at, f.id), '[]')
      FROM public.pool_fixtures pf JOIN public.fixtures f ON f.id = pf.fixture_id WHERE pf.pool_id = pid),
    'leaderboard', CASE WHEN locked THEN (SELECT coalesce(jsonb_agg(x ORDER BY x.rank, x.handle), '[]') FROM (
        SELECT pr.handle, s.correct, rank() OVER (ORDER BY s.correct DESC) AS rank, s.user_id = uid AS me,
               (SELECT t.prize_ugx FROM public.tickets t WHERE t.id = s.ticket_id) AS prize
        FROM public.ticket_scores(pid, true) s JOIN public.profiles pr ON pr.id = s.user_id
        ORDER BY s.correct DESC LIMIT 200) x) ELSE '[]'::JSONB END,
    'settlement', (SELECT to_jsonb(s) - 'txn_id' - 'settled_by' FROM public.settlements s WHERE s.pool_id = pid));
END $$;

-- Shared by enter and update: checks picks cover every counting match and nothing else.
CREATE FUNCTION public.write_picks(tid UUID, pid UUID, picks JSONB) RETURNS INT
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE missing INT; extra INT; n INT;
BEGIN
  IF jsonb_typeof(picks) IS DISTINCT FROM 'object' THEN PERFORM public.fail('Picks are missing'); END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each_text(picks) WHERE value NOT IN ('H', 'D', 'A') OR key !~ '^[0-9]{1,18}$') THEN
    PERFORM public.fail('Each pick must be H, D or A');
  END IF;
  SELECT count(*) INTO extra FROM jsonb_object_keys(picks) k
    WHERE NOT EXISTS (SELECT 1 FROM public.pool_fixtures pf WHERE pf.pool_id = pid AND pf.fixture_id = k::BIGINT);
  IF extra > 0 THEN PERFORM public.fail('Some picks are for matches that are not in this pool'); END IF;
  SELECT count(*) INTO missing FROM public.pool_fixtures pf JOIN public.fixtures f ON f.id = pf.fixture_id
    WHERE pf.pool_id = pid AND NOT public.fixture_is_void(f.status) AND NOT picks ? f.id::TEXT;
  IF missing > 0 THEN PERFORM public.fail('Pick Home, Draw or Away for every match (' || missing || ' left)'); END IF;
  DELETE FROM public.predictions WHERE ticket_id = tid;
  INSERT INTO public.predictions (ticket_id, fixture_id, pick)
    SELECT tid, key::BIGINT, value::public.pick_outcome FROM jsonb_each_text(picks);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE FUNCTION public.api_enter_pool(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); pid UUID := public.uid_of(p, 'pool_id'); pr public.profiles; pl public.pools;
        st TEXT; spent BIGINT; tid UUID; txn UUID := gen_random_uuid();
BEGIN
  pr := public.active_player(uid);
  IF pr.break_until > now() THEN PERFORM public.fail('You are on a break until ' || to_char(pr.break_until AT TIME ZONE 'Africa/Kampala', 'DD Mon YYYY HH24:MI') || ' EAT'); END IF;
  SELECT * INTO pl FROM public.pools WHERE id = pid FOR SHARE;
  IF NOT FOUND OR NOT public.can_see_pool(pid, uid) THEN PERFORM public.fail('Pool not found'); END IF;
  st := public.pool_state(pid);
  IF st NOT IN ('open', 'closing') THEN PERFORM public.fail('This pool is ' || st || ' and not taking entries'); END IF;
  IF EXISTS (SELECT 1 FROM public.tickets WHERE pool_id = pid AND user_id = uid) THEN PERFORM public.fail('You already have a ticket in this pool. You can edit it until it locks.'); END IF;
  IF public.balance_of('user:' || uid) < pl.entry_fee_ugx THEN PERFORM public.fail('Not enough simulated balance for this entry'); END IF;
  IF pr.weekly_limit_ugx > 0 THEN
    SELECT coalesce(-sum(amount_ugx), 0) INTO spent FROM public.ledger_entries
      WHERE account = 'user:' || uid AND kind = 'entry' AND created_at > now() - interval '7 days';
    IF spent + pl.entry_fee_ugx > pr.weekly_limit_ugx THEN PERFORM public.fail('This entry would go over your weekly limit'); END IF;
  END IF;

  INSERT INTO public.tickets (pool_id, user_id) VALUES (pid, uid) RETURNING id INTO tid;
  PERFORM public.write_picks(tid, pid, p -> 'picks');
  PERFORM public.transfer(txn, 'entry', 'user:' || uid, 'pool:' || pid, pl.entry_fee_ugx, pid, 'Entry: ' || pl.name);
  PERFORM public.audit(uid, 'ticket.enter', tid::TEXT, jsonb_build_object('pool', pid, 'fee', pl.entry_fee_ugx));
  PERFORM public.notify(uid, 'Ticket confirmed', 'You entered ' || pl.name || '. You can change picks until it locks.', 'pool.html?id=' || pid);
  RETURN jsonb_build_object('ticket_id', tid, 'pool', public.pool_json(pid, uid), 'balance', public.balance_of('user:' || uid));
END $$;

CREATE FUNCTION public.api_update_ticket(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); t public.tickets;
BEGIN
  PERFORM public.active_player(uid);
  SELECT * INTO t FROM public.tickets WHERE id = public.uid_of(p, 'ticket_id') AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.fail('Ticket not found'); END IF;
  IF public.pool_state(t.pool_id) NOT IN ('open', 'closing') THEN PERFORM public.fail('This pool is locked. Picks can no longer change.'); END IF;
  PERFORM public.write_picks(t.id, t.pool_id, p -> 'picks');
  UPDATE public.tickets SET updated_at = now() WHERE id = t.id;
  PERFORM public.audit(uid, 'ticket.update', t.id::TEXT);
  RETURN jsonb_build_object('ticket_id', t.id, 'pool', public.pool_json(t.pool_id, uid));
END $$;

CREATE FUNCTION public.api_my_tickets(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(public.pool_json(t.pool_id, t.user_id) || jsonb_build_object(
      'ticket_id', t.id, 'correct', coalesce(t.correct, s.correct), 'rank', t.rank, 'prize', t.prize_ugx, 'entered_at', t.created_at)
    ORDER BY t.created_at DESC), '[]')
  FROM public.tickets t
  LEFT JOIN LATERAL (SELECT correct FROM public.ticket_scores(t.pool_id, true) x WHERE x.ticket_id = t.id) s ON true
  WHERE t.user_id = public.uid_of(p)
$$;

CREATE FUNCTION public.api_notifications(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); out JSONB;
BEGIN
  SELECT coalesce(jsonb_agg(n ORDER BY n.id DESC), '[]') INTO out FROM (
    SELECT id, title, body, link, read_at, created_at FROM public.notifications WHERE user_id = uid ORDER BY id DESC LIMIT 100) n;
  IF (p ->> 'mark_read')::BOOLEAN THEN UPDATE public.notifications SET read_at = now() WHERE user_id = uid AND read_at IS NULL; END IF;
  RETURN out;
END $$;

-- ---------------------------------------------------------------- groups and private pools
CREATE FUNCTION public.new_invite_code() RETURNS TEXT
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE c TEXT; alphabet TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
BEGIN
  LOOP
    SELECT string_agg(substr(alphabet, 1 + floor(random() * length(alphabet))::INT, 1), '') INTO c FROM generate_series(1, 6);
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.groups WHERE invite_code = c);
  END LOOP;
  RETURN c;
END $$;

CREATE FUNCTION public.api_create_group(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); gid UUID;
BEGIN
  PERFORM public.active_player(uid);
  IF (SELECT count(*) FROM public.groups WHERE owner_id = uid AND suspended_at IS NULL) >= 10 THEN PERFORM public.fail('You can own up to 10 groups'); END IF;
  INSERT INTO public.groups (owner_id, name, description, approval_required, invite_code)
  VALUES (uid, btrim(p ->> 'name'), coalesce(p ->> 'description', ''), coalesce((p ->> 'approval_required')::BOOLEAN, false), public.new_invite_code())
  RETURNING id INTO gid;
  INSERT INTO public.group_members (group_id, user_id, role, status) VALUES (gid, uid, 'owner', 'member');
  PERFORM public.audit(uid, 'group.create', gid::TEXT);
  RETURN public.api_group(jsonb_build_object('user_id', uid, 'group_id', gid));
END $$;

CREATE FUNCTION public.api_group(p JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); g public.groups; m public.group_members;
BEGIN
  SELECT * INTO g FROM public.groups WHERE id = public.uid_of(p, 'group_id');
  SELECT * INTO m FROM public.group_members WHERE group_id = g.id AND user_id = uid;
  IF g.id IS NULL OR m.status IS DISTINCT FROM 'member' THEN PERFORM public.fail('Group not found'); END IF;
  RETURN jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description, 'color', g.color_hex,
    'approval_required', g.approval_required, 'suspended', g.suspended_at IS NOT NULL, 'my_role', m.role,
    'invite_code', g.invite_code,
    'members', (SELECT jsonb_agg(jsonb_build_object('handle', pr.handle, 'name', pr.full_name, 'role', gm.role, 'status', gm.status,
                  'user_id', CASE WHEN m.role = 'owner' THEN gm.user_id END) ORDER BY gm.role DESC, gm.joined_at)
                FROM public.group_members gm JOIN public.profiles pr ON pr.id = gm.user_id
                WHERE gm.group_id = g.id AND (gm.status = 'member' OR m.role = 'owner') AND gm.status <> 'removed'),
    'pools', public.api_pools(jsonb_build_object('user_id', uid, 'group_id', g.id)));
END $$;

CREATE FUNCTION public.api_my_groups(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'color', g.color_hex, 'my_role', m.role, 'status', m.status,
    'members', (SELECT count(*) FROM public.group_members x WHERE x.group_id = g.id AND x.status = 'member')) ORDER BY g.name), '[]')
  FROM public.group_members m JOIN public.groups g ON g.id = m.group_id
  WHERE m.user_id = public.uid_of(p) AND m.status <> 'removed'
$$;

CREATE FUNCTION public.api_join_group(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); g public.groups; st public.member_status;
BEGIN
  PERFORM public.active_player(uid);
  SELECT * INTO g FROM public.groups WHERE invite_code = upper(btrim(p ->> 'code'));
  IF NOT FOUND OR g.suspended_at IS NOT NULL THEN PERFORM public.fail('That invite code is not valid'); END IF;
  SELECT status INTO st FROM public.group_members WHERE group_id = g.id AND user_id = uid;
  IF st = 'member' THEN RETURN jsonb_build_object('group_id', g.id, 'status', 'member'); END IF;
  IF st = 'removed' THEN PERFORM public.fail('You cannot rejoin this group. Ask the owner.'); END IF;
  st := CASE WHEN g.approval_required THEN 'pending' ELSE 'member' END;
  INSERT INTO public.group_members (group_id, user_id, status) VALUES (g.id, uid, st)
    ON CONFLICT (group_id, user_id) DO UPDATE SET status = EXCLUDED.status;
  PERFORM public.audit(uid, 'group.join', g.id::TEXT, jsonb_build_object('status', st));
  IF st = 'pending' THEN PERFORM public.notify(g.owner_id, 'Join request', 'Someone asked to join ' || g.name || '.', 'group.html?id=' || g.id); END IF;
  RETURN jsonb_build_object('group_id', g.id, 'status', st);
END $$;

CREATE FUNCTION public.api_set_member(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); gid UUID := public.uid_of(p, 'group_id'); target UUID := public.uid_of(p, 'member_id');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.groups WHERE id = gid AND owner_id = uid) THEN PERFORM public.fail('Only the group owner can do that'); END IF;
  IF target = uid THEN PERFORM public.fail('The owner cannot change their own membership'); END IF;
  IF p ->> 'status' NOT IN ('member', 'removed') THEN PERFORM public.fail('Invalid status'); END IF;
  UPDATE public.group_members SET status = (p ->> 'status')::public.member_status WHERE group_id = gid AND user_id = target;
  PERFORM public.audit(uid, 'group.set_member', gid::TEXT, jsonb_build_object('member', target, 'status', p ->> 'status'));
  RETURN public.api_group(p);
END $$;

CREATE FUNCTION public.api_regenerate_invite(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); gid UUID := public.uid_of(p, 'group_id');
BEGIN
  UPDATE public.groups SET invite_code = public.new_invite_code() WHERE id = gid AND owner_id = uid;
  IF NOT FOUND THEN PERFORM public.fail('Only the group owner can do that'); END IF;
  PERFORM public.audit(uid, 'group.regenerate_invite', gid::TEXT);
  RETURN public.api_group(p);
END $$;

CREATE FUNCTION public.api_create_private_pool(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); gid UUID := public.uid_of(p, 'group_id'); g public.groups; fee BIGINT;
        rules JSONB := (SELECT value FROM public.settings WHERE key = 'private_fee'); pid UUID; n INT;
        cutoff TIMESTAMPTZ := now() + make_interval(mins => public.setting_int('lock_lead_minutes')::INT + 30);
BEGIN
  PERFORM public.active_player(uid);
  SELECT * INTO g FROM public.groups WHERE id = gid AND owner_id = uid;
  IF NOT FOUND THEN PERFORM public.fail('Only the group owner can create pools'); END IF;
  IF g.suspended_at IS NOT NULL THEN PERFORM public.fail('This group is suspended'); END IF;
  BEGIN fee := (p ->> 'entry_fee')::BIGINT; EXCEPTION WHEN others THEN PERFORM public.fail('Enter a whole-number entry fee'); END;
  IF fee IS NULL OR fee < (rules ->> 'min')::BIGINT OR fee > (rules ->> 'max')::BIGINT OR fee % (rules ->> 'step')::BIGINT <> 0 THEN
    PERFORM public.fail('Entry fee must be between ' || (rules ->> 'min') || ' and ' || (rules ->> 'max') || ' UGX in steps of ' || (rules ->> 'step'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.game_weeks WHERE id = p ->> 'game_week_id') THEN PERFORM public.fail('Game week not found'); END IF;

  INSERT INTO public.pools (game_week_id, kind, group_id, name, entry_fee_ugx, created_by)
  VALUES (p ->> 'game_week_id', 'private', gid, coalesce(nullif(btrim(p ->> 'name'), ''), g.name || ' pool'), fee, uid)
  RETURNING id INTO pid;
  INSERT INTO public.pool_fixtures (pool_id, fixture_id)
    SELECT pid, f.id FROM public.fixtures f
    WHERE f.game_week_id = p ->> 'game_week_id' AND f.status = 'scheduled' AND f.kickoff_at > cutoff
      AND (p -> 'fixture_ids' IS NULL OR f.id IN (SELECT jsonb_array_elements_text(p -> 'fixture_ids')::BIGINT));
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n < public.setting_int('min_fixtures') THEN
    PERFORM public.fail('A pool needs at least ' || public.setting_int('min_fixtures') || ' upcoming matches (found ' || n || ')');
  END IF;
  PERFORM public.audit(uid, 'pool.create_private', pid::TEXT, jsonb_build_object('group', gid, 'fee', fee, 'fixtures', n));
  RETURN public.pool_json(pid, uid);
END $$;

CREATE FUNCTION public.api_report(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE rid BIGINT;
BEGIN
  INSERT INTO public.reports (reporter_id, target_type, target_id, reason)
  VALUES (public.uid_of(p), p ->> 'target_type', p ->> 'target_id', btrim(p ->> 'reason')) RETURNING id INTO rid;
  RETURN jsonb_build_object('report_id', rid);
END $$;

CREATE FUNCTION public.api_game_weeks(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'starts_at', w.starts_at, 'ends_at', w.ends_at,
    'fixtures', (SELECT count(*) FROM public.fixtures f WHERE f.game_week_id = w.id)) ORDER BY w.starts_at DESC), '[]')
  FROM public.game_weeks w WHERE w.ends_at > now() - interval '35 days'
$$;

-- ---------------------------------------------------------------- football data sync (server only)
-- p: { provider, game_weeks: [{id,name,startsAt,endsAt}], fixtures: [normalised feed fixtures] }
CREATE FUNCTION public.api_sync_fixtures(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f JSONB; fx public.fixtures; st public.fixture_status; created INT := 0; pools_made INT := 0; w RECORD;
        lvl BIGINT; pid UUID; n INT; cutoff TIMESTAMPTZ := now() + make_interval(mins => public.setting_int('lock_lead_minutes')::INT + 60);
BEGIN
  INSERT INTO public.game_weeks (id, name, starts_at, ends_at)
    SELECT x ->> 'id', x ->> 'name', to_timestamp((x ->> 'startsAt')::BIGINT / 1000.0), to_timestamp((x ->> 'endsAt')::BIGINT / 1000.0)
    FROM jsonb_array_elements(coalesce(p -> 'game_weeks', '[]')) x
  ON CONFLICT (id) DO NOTHING;

  FOR f IN SELECT * FROM jsonb_array_elements(coalesce(p -> 'fixtures', '[]')) LOOP
    st := (f ->> 'status')::public.fixture_status;
    SELECT * INTO fx FROM public.fixtures WHERE provider_ref = f ->> 'providerRef' FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.fixtures (game_week_id, provider, provider_ref, competition, home_team, away_team, venue, kickoff_at, status, status_note)
      VALUES (f ->> 'gwId', coalesce(p ->> 'provider', 'provider'), f ->> 'providerRef', coalesce(f ->> 'league', ''), f ->> 'home', f ->> 'away',
              coalesce(f ->> 'venue', ''), to_timestamp((f ->> 'kickoff')::BIGINT / 1000.0), st, coalesce(f ->> 'statusNote', ''))
      RETURNING * INTO fx;
      created := created + 1;
    ELSE
      UPDATE public.fixtures SET
        status = CASE WHEN result_confirmed_at IS NOT NULL OR source_locked(fx) THEN status ELSE st END,
        status_note = coalesce(f ->> 'statusNote', status_note),
        kickoff_at = CASE WHEN status = 'scheduled' THEN to_timestamp((f ->> 'kickoff')::BIGINT / 1000.0) ELSE kickoff_at END,
        updated_at = now()
      WHERE id = fx.id;
    END IF;
    UPDATE public.fixtures SET
      live_home = (f -> 'live' ->> 'home')::SMALLINT, live_away = (f -> 'live' ->> 'away')::SMALLINT, live_minute = (f -> 'live' ->> 'minute')::SMALLINT
    WHERE id = fx.id;
    IF f -> 'result90' IS NOT NULL AND jsonb_typeof(f -> 'result90') = 'object' THEN
      IF fx.result_confirmed_at IS NULL THEN
        UPDATE public.fixtures SET home_goals = (f -> 'result90' ->> 'home')::SMALLINT, away_goals = (f -> 'result90' ->> 'away')::SMALLINT,
               result_source = coalesce(p ->> 'provider', 'provider') WHERE id = fx.id;
      ELSIF fx.home_goals IS DISTINCT FROM (f -> 'result90' ->> 'home')::SMALLINT OR fx.away_goals IS DISTINCT FROM (f -> 'result90' ->> 'away')::SMALLINT THEN
        UPDATE public.fixtures SET provider_mismatch = true WHERE id = fx.id;
      END IF;
    END IF;
  END LOOP;

  -- Six public pools per week that has enough upcoming matches and no public pools yet.
  FOR w IN SELECT gw.id, gw.name FROM public.game_weeks gw
           WHERE gw.ends_at > now() AND NOT EXISTS (SELECT 1 FROM public.pools pl WHERE pl.game_week_id = gw.id AND pl.kind = 'public') LOOP
    SELECT count(*) INTO n FROM public.fixtures WHERE game_week_id = w.id AND status = 'scheduled' AND kickoff_at > cutoff;
    CONTINUE WHEN n < public.setting_int('min_fixtures');
    FOR lvl IN SELECT jsonb_array_elements_text(value)::BIGINT FROM public.settings WHERE key = 'entry_levels' LOOP
      INSERT INTO public.pools (game_week_id, kind, name, entry_fee_ugx) VALUES (w.id, 'public', w.name || ' · UGX ' || to_char(lvl, 'FM999,999'), lvl) RETURNING id INTO pid;
      INSERT INTO public.pool_fixtures (pool_id, fixture_id)
        SELECT pid, id FROM public.fixtures WHERE game_week_id = w.id AND status = 'scheduled' AND kickoff_at > cutoff;
      pools_made := pools_made + 1;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('fixtures_created', created, 'fixtures_seen', jsonb_array_length(coalesce(p -> 'fixtures', '[]')), 'pools_created', pools_made);
END $$;

-- Admin-set void statuses stick: the feed cannot undo them.
CREATE FUNCTION public.source_locked(fx public.fixtures) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $$ SELECT fx.status_note LIKE 'Admin:%' $$;

-- ---------------------------------------------------------------- admin
CREATE FUNCTION public.api_admin_overview(p JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.require_admin(public.uid_of(p, 'admin_id'));
  RETURN jsonb_build_object(
    'players', (SELECT count(*) FROM public.profiles),
    'tickets_7d', (SELECT count(*) FROM public.tickets WHERE created_at > now() - interval '7 days'),
    'results_to_confirm', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'home', f.home_team, 'away', f.away_team, 'competition', f.competition,
        'kickoff_at', f.kickoff_at, 'status', f.status, 'home_goals', f.home_goals, 'away_goals', f.away_goals, 'source', f.result_source) ORDER BY f.kickoff_at), '[]')
      FROM public.fixtures f WHERE f.status = 'final' AND f.result_confirmed_at IS NULL
        AND EXISTS (SELECT 1 FROM public.pool_fixtures pf WHERE pf.fixture_id = f.id)),
    'mismatches', (SELECT count(*) FROM public.fixtures WHERE provider_mismatch),
    'pools_ready', (SELECT coalesce(jsonb_agg(pl.id), '[]') FROM public.pools pl WHERE public.pool_state(pl.id) = 'review'),
    'open_reports', (SELECT count(*) FROM public.reports WHERE resolved_at IS NULL),
    'platform_balance', public.balance_of('platform'));
END $$;

CREATE FUNCTION public.api_admin_confirm_result(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); fx public.fixtures;
BEGIN
  PERFORM public.require_admin(aid);
  SELECT * INTO fx FROM public.fixtures WHERE id = (p ->> 'fixture_id')::BIGINT FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.fail('Match not found'); END IF;
  IF EXISTS (SELECT 1 FROM public.pool_fixtures pf JOIN public.settlements s ON s.pool_id = pf.pool_id WHERE pf.fixture_id = fx.id) THEN
    PERFORM public.fail('A pool with this match is already settled. Reverse that settlement first.');
  END IF;
  IF p ? 'home_goals' THEN
    IF (p ->> 'home_goals')::INT NOT BETWEEN 0 AND 30 OR (p ->> 'away_goals')::INT NOT BETWEEN 0 AND 30 THEN PERFORM public.fail('Enter a valid score'); END IF;
    UPDATE public.fixtures SET home_goals = (p ->> 'home_goals')::SMALLINT, away_goals = (p ->> 'away_goals')::SMALLINT, result_source = 'admin' WHERE id = fx.id;
  ELSIF fx.home_goals IS NULL THEN PERFORM public.fail('There is no score to confirm yet');
  END IF;
  UPDATE public.fixtures SET status = 'final', result_confirmed_at = now(), result_confirmed_by = aid, provider_mismatch = false, updated_at = now() WHERE id = fx.id;
  PERFORM public.audit(aid, 'fixture.confirm_result', fx.id::TEXT, jsonb_build_object('before', jsonb_build_array(fx.home_goals, fx.away_goals), 'input', p - 'admin_id'));
  RETURN (SELECT to_jsonb(f) FROM public.fixtures f WHERE f.id = fx.id);
END $$;

CREATE FUNCTION public.api_admin_set_fixture_status(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id');
BEGIN
  PERFORM public.require_admin(aid);
  UPDATE public.fixtures SET status = (p ->> 'status')::public.fixture_status,
    status_note = 'Admin: ' || coalesce(p ->> 'note', ''), updated_at = now()
  WHERE id = (p ->> 'fixture_id')::BIGINT;
  IF NOT FOUND THEN PERFORM public.fail('Match not found'); END IF;
  PERFORM public.audit(aid, 'fixture.set_status', p ->> 'fixture_id', p - 'admin_id');
  RETURN (SELECT to_jsonb(f) FROM public.fixtures f WHERE f.id = (p ->> 'fixture_id')::BIGINT);
END $$;

-- Pays the pot to the top score, split equally between ties. The indivisible
-- remainder goes to the platform account. All-void pools are refunded.
CREATE FUNCTION public.api_admin_settle_pool(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); pid UUID := public.uid_of(p, 'pool_id'); pl public.pools;
        txn UUID := gen_random_uuid(); n INT; pot BIGINT; fee BIGINT; prize BIGINT; counting INT; top INT; winners INT;
        share BIGINT := 0; rem BIGINT := 0; k TEXT; r RECORD;
BEGIN
  PERFORM public.require_admin(aid);
  SELECT * INTO pl FROM public.pools WHERE id = pid FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.fail('Pool not found'); END IF;
  IF public.pool_state(pid) <> 'review' THEN PERFORM public.fail('This pool is ' || public.pool_state(pid) || ', not ready to settle'); END IF;

  SELECT count(*) INTO n FROM public.tickets WHERE pool_id = pid;
  pot := public.balance_of('pool:' || pid);
  IF pot <> n * pl.entry_fee_ugx THEN RAISE EXCEPTION 'Pool % balance % does not match % entries', pid, pot, n; END IF;
  SELECT count(*) INTO counting FROM public.pool_fixtures pf JOIN public.fixtures f ON f.id = pf.fixture_id
    WHERE pf.pool_id = pid AND NOT public.fixture_is_void(f.status);

  IF counting = 0 THEN
    k := 'refund'; fee := 0; prize := pot; winners := 0;
    FOR r IN SELECT id, user_id FROM public.tickets WHERE pool_id = pid LOOP
      PERFORM public.transfer(txn, 'entry_refund', 'pool:' || pid, 'user:' || r.user_id, pl.entry_fee_ugx, pid, 'Refund: every match was void in ' || pl.name);
      PERFORM public.notify(r.user_id, 'Entry refunded', pl.name || ' was refunded because every match was void.', 'pool.html?id=' || pid);
    END LOOP;
  ELSE
    k := 'payout';
    fee := floor(pot * public.setting_int('platform_fee_bps') / 10000.0)::BIGINT;
    prize := pot - fee;
    UPDATE public.tickets t SET correct = s.correct, rank = s.rk
      FROM (SELECT ticket_id, correct, rank() OVER (ORDER BY correct DESC) AS rk FROM public.ticket_scores(pid, false)) s
      WHERE t.id = s.ticket_id;
    SELECT max(correct) INTO top FROM public.tickets WHERE pool_id = pid;
    SELECT count(*) INTO winners FROM public.tickets WHERE pool_id = pid AND correct = top;
    IF winners > 0 THEN share := prize / winners; END IF;
    rem := prize - share * winners;
    FOR r IN SELECT id, user_id, correct FROM public.tickets WHERE pool_id = pid LOOP
      IF r.correct = top AND share > 0 THEN
        UPDATE public.tickets SET prize_ugx = share WHERE id = r.id;
        PERFORM public.transfer(txn, 'prize', 'pool:' || pid, 'user:' || r.user_id, share, pid, 'Prize: ' || pl.name);
        PERFORM public.notify(r.user_id, 'You won!', 'Top score in ' || pl.name || ' with ' || r.correct || ' correct. ' || share || ' UGX simulated prize added.', 'pool.html?id=' || pid);
      ELSE
        PERFORM public.notify(r.user_id, 'Results are in', 'You got ' || r.correct || ' correct in ' || pl.name || '.', 'pool.html?id=' || pid);
      END IF;
    END LOOP;
    PERFORM public.transfer(txn, 'remainder', 'pool:' || pid, 'platform', fee + rem, pid, 'Fee and indivisible remainder: ' || pl.name);
  END IF;

  INSERT INTO public.settlements (pool_id, kind, entries, pot_ugx, platform_fee_ugx, prize_ugx, top_score, winners, share_ugx, remainder_ugx, counting_fixtures, settled_by, txn_id)
  VALUES (pid, k, n, pot, fee, prize, top, coalesce(winners, 0), share, rem, counting, aid, txn);
  PERFORM public.audit(aid, 'pool.settle', pid::TEXT, jsonb_build_object('kind', k, 'pot', pot, 'winners', winners, 'share', share, 'remainder', rem));
  RETURN (SELECT to_jsonb(s) FROM public.settlements s WHERE s.pool_id = pid);
END $$;

-- Undo a settlement (for a corrected result). Posts mirror entries; nothing is deleted from the ledger.
CREATE FUNCTION public.api_admin_reverse_settlement(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); pid UUID := public.uid_of(p, 'pool_id'); s public.settlements; txn UUID := gen_random_uuid();
BEGIN
  PERFORM public.require_admin(aid);
  IF length(coalesce(p ->> 'reason', '')) < 5 THEN PERFORM public.fail('Give a reason for the reversal'); END IF;
  SELECT * INTO s FROM public.settlements WHERE pool_id = pid FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.fail('This pool is not settled'); END IF;
  INSERT INTO public.ledger_entries (txn_id, account, amount_ugx, kind, pool_id, memo)
    SELECT txn, account, -amount_ugx, 'reversal', pool_id, 'Reversal: ' || (p ->> 'reason') FROM public.ledger_entries WHERE txn_id = s.txn_id;
  UPDATE public.tickets SET correct = NULL, rank = NULL, prize_ugx = 0 WHERE pool_id = pid;
  UPDATE public.fixtures f SET result_confirmed_at = NULL, result_confirmed_by = NULL
    WHERE (p ->> 'fixture_id') IS NOT NULL AND f.id = (p ->> 'fixture_id')::BIGINT;
  DELETE FROM public.settlements WHERE pool_id = pid;
  PERFORM public.audit(aid, 'pool.reverse_settlement', pid::TEXT, jsonb_build_object('reason', p ->> 'reason', 'settlement', to_jsonb(s)));
  RETURN public.pool_json(pid, aid);
END $$;

CREATE FUNCTION public.api_admin_suspend_pool(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); pid UUID := public.uid_of(p, 'pool_id');
BEGIN
  PERFORM public.require_admin(aid);
  UPDATE public.pools SET suspended_at = CASE WHEN (p ->> 'suspended')::BOOLEAN THEN now() END WHERE id = pid;
  PERFORM public.audit(aid, 'pool.suspend', pid::TEXT, p - 'admin_id');
  RETURN public.pool_json(pid, aid);
END $$;

CREATE FUNCTION public.api_admin_users(p JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.require_admin(public.uid_of(p, 'admin_id'));
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'full_name', full_name, 'phone', phone_e164, 'handle', handle,
            'district', district, 'role', role, 'status', status, 'created_at', created_at, 'balance', public.balance_of('user:' || id)) ORDER BY created_at DESC), '[]')
          FROM (SELECT * FROM public.profiles
                WHERE p ->> 'q' IS NULL OR full_name ILIKE '%' || (p ->> 'q') || '%' OR phone_e164 LIKE '%' || (p ->> 'q') || '%' OR handle ILIKE '%' || (p ->> 'q') || '%'
                ORDER BY created_at DESC LIMIT 100) x);
END $$;

CREATE FUNCTION public.api_admin_set_user_status(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); target UUID := public.uid_of(p, 'target_id');
BEGIN
  PERFORM public.require_admin(aid);
  IF target = aid THEN PERFORM public.fail('You cannot change your own status'); END IF;
  UPDATE public.profiles SET status = (p ->> 'status')::public.account_status, updated_at = now() WHERE id = target;
  IF NOT FOUND THEN PERFORM public.fail('Account not found'); END IF;
  PERFORM public.audit(aid, 'user.set_status', target::TEXT, p - 'admin_id');
  RETURN public.api_me(jsonb_build_object('user_id', target));
END $$;

CREATE FUNCTION public.api_admin_audit(p JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.require_admin(public.uid_of(p, 'admin_id'));
  RETURN (SELECT coalesce(jsonb_agg(a ORDER BY a.id DESC), '[]') FROM (SELECT * FROM public.audit_log ORDER BY id DESC LIMIT 200) a);
END $$;

-- ---------------------------------------------------------------- row level security
-- The API uses the service role, which bypasses RLS. These policies only matter
-- if a browser ever talks to Supabase directly with a player's own session.
ALTER TABLE public.settings       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_members  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_weeks     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fixtures       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pools          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pool_fixtures  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settlements    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tickets        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.predictions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log      ENABLE ROW LEVEL SECURITY;

CREATE POLICY "read settings"       ON public.settings       FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "read game weeks"     ON public.game_weeks     FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "read fixtures"       ON public.fixtures       FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "read public pools"   ON public.pools          FOR SELECT TO anon, authenticated USING (kind = 'public');
CREATE POLICY "read pool fixtures"  ON public.pool_fixtures  FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "read settlements"    ON public.settlements    FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "own profile"         ON public.profiles       FOR SELECT TO authenticated USING (id = (SELECT auth.uid()));
CREATE POLICY "own tickets"         ON public.tickets        FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY "own predictions"     ON public.predictions    FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.tickets t WHERE t.id = ticket_id AND t.user_id = (SELECT auth.uid())));
CREATE POLICY "own ledger"          ON public.ledger_entries FOR SELECT TO authenticated USING (account = 'user:' || (SELECT auth.uid()));
CREATE POLICY "own notifications"   ON public.notifications  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY "own memberships"     ON public.group_members  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
-- groups, reports, audit_log: no browser access at all.

-- Browsers may read, never write. Writes go through the API.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON public.account_balances FROM anon, authenticated;

-- Only the API's service role may run TATU functions.
DO $$
DECLARE fn RECORD;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.prokind = 'f'
              AND p.proname NOT IN ('fixture_is_void', 'fixture_outcome') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.sig);
  END LOOP;
END $$;
