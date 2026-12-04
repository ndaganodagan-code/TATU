-- TATU admin tools for the live site: create public pools by hand, cancel and
-- refund a pool, add or edit matches and game weeks, and change settings.
-- Every function re-checks the admin role and writes to the audit log. Like all
-- api_* functions they can only be called by the server (service_role).

-- Hand-made public pools may sit beside the automatic ones (for example a
-- "Saturday only" pool at the same entry level), so the one-per-level rule goes.
-- The automatic sync still only fills a week that has no public pools at all.
DROP INDEX IF EXISTS public.pools_public_level_key;

-- Settings the site shows to everyone (rules, levels, fees). No secrets live in settings.
CREATE FUNCTION public.api_public_settings(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_object_agg(key, value), '{}') FROM public.settings
  WHERE key IN ('min_fixtures', 'min_fixtures_private', 'lock_lead_minutes', 'platform_fee_bps', 'top_up_amount',
                'starting_balance', 'max_balance', 'entry_levels', 'private_fee', 'min_age')
$$;

-- p: { admin_id, values: { key: number } }. Only the keys below can change, within safe ranges.
CREATE FUNCTION public.api_admin_update_settings(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); k TEXT; raw TEXT; val BIGINT; lo BIGINT; hi BIGINT; label TEXT; changed JSONB := '{}';
BEGIN
  PERFORM public.require_admin(aid);
  IF jsonb_typeof(p -> 'values') IS DISTINCT FROM 'object' THEN PERFORM public.fail('Nothing to save'); END IF;
  FOR k, raw IN SELECT key, value #>> '{}' FROM jsonb_each(p -> 'values') LOOP
    SELECT x.lo, x.hi, x.label INTO lo, hi, label FROM (VALUES
      ('min_fixtures', 1, 60, 'Minimum matches in a public pool'),
      ('min_fixtures_private', 1, 60, 'Minimum matches in a private pool'),
      ('lock_lead_minutes', 0, 120, 'Lock time before kick-off (minutes)'),
      ('platform_fee_bps', 0, 3000, 'Pot fee (basis points)'),
      ('top_up_amount', 1000, 500000, 'Play money top-up')) AS x(sk, lo, hi, label) WHERE x.sk = k;
    IF label IS NULL THEN PERFORM public.fail('The setting ' || k || ' cannot be changed here'); END IF;
    IF raw IS NULL OR raw !~ '^[0-9]+$' THEN PERFORM public.fail(label || ' must be a whole number'); END IF;
    val := raw::BIGINT;
    IF val < lo OR val > hi THEN PERFORM public.fail(label || ' must be between ' || lo || ' and ' || hi); END IF;
    INSERT INTO public.settings (key, value) VALUES (k, to_jsonb(val)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
    changed := changed || jsonb_build_object(k, val);
    label := NULL;
  END LOOP;
  PERFORM public.audit(aid, 'settings.update', 'settings', changed);
  RETURN public.api_public_settings('{}');
END $$;

-- p: { admin_id, id?, name, starts_at, ends_at } (times as ISO strings). New ids are w + start date in EAT.
CREATE FUNCTION public.api_admin_save_game_week(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); s TIMESTAMPTZ; e TIMESTAMPTZ; nm TEXT := btrim(coalesce(p ->> 'name', '')); wid TEXT;
BEGIN
  PERFORM public.require_admin(aid);
  BEGIN s := (p ->> 'starts_at')::TIMESTAMPTZ; e := (p ->> 'ends_at')::TIMESTAMPTZ;
  EXCEPTION WHEN others THEN PERFORM public.fail('Enter a start and end date'); END;
  IF s IS NULL OR e IS NULL THEN PERFORM public.fail('Enter a start and end date'); END IF;
  IF e <= s THEN PERFORM public.fail('The game week must end after it starts'); END IF;
  IF e - s > interval '14 days' THEN PERFORM public.fail('A game week can last at most 14 days'); END IF;
  IF length(nm) NOT BETWEEN 3 AND 40 THEN PERFORM public.fail('Give the game week a name of 3 to 40 characters'); END IF;
  IF p ->> 'id' IS NULL THEN
    wid := 'w' || to_char(s AT TIME ZONE 'Africa/Kampala', 'YYYYMMDD');
    IF EXISTS (SELECT 1 FROM public.game_weeks WHERE id = wid) THEN PERFORM public.fail('A game week starting that day already exists'); END IF;
    INSERT INTO public.game_weeks (id, name, starts_at, ends_at) VALUES (wid, nm, s, e);
    PERFORM public.audit(aid, 'gameweek.create', wid, jsonb_build_object('name', nm, 'starts_at', s, 'ends_at', e));
  ELSE
    wid := p ->> 'id';
    IF EXISTS (SELECT 1 FROM public.fixtures f WHERE f.game_week_id = wid AND (f.kickoff_at < s OR f.kickoff_at >= e)) THEN
      PERFORM public.fail('Some matches in this week would fall outside the new dates');
    END IF;
    UPDATE public.game_weeks SET name = nm, starts_at = s, ends_at = e WHERE id = wid;
    IF NOT FOUND THEN PERFORM public.fail('Game week not found'); END IF;
    PERFORM public.audit(aid, 'gameweek.update', wid, jsonb_build_object('name', nm, 'starts_at', s, 'ends_at', e));
  END IF;
  RETURN (SELECT to_jsonb(w) FROM public.game_weeks w WHERE w.id = wid);
END $$;

-- p: { admin_id, id?, game_week_id, home, away, venue?, competition?, kickoff_at }
-- Adds a match by hand, or edits one that hasn't kicked off and isn't in a locked pool.
CREATE FUNCTION public.api_admin_save_fixture(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); w public.game_weeks; fx public.fixtures; k TIMESTAMPTZ; fid BIGINT;
        h TEXT := btrim(coalesce(p ->> 'home', '')); a TEXT := btrim(coalesce(p ->> 'away', ''));
        v TEXT := btrim(coalesce(p ->> 'venue', '')); c TEXT := btrim(coalesce(p ->> 'competition', ''));
BEGIN
  PERFORM public.require_admin(aid);
  SELECT * INTO w FROM public.game_weeks WHERE id = p ->> 'game_week_id';
  IF NOT FOUND THEN PERFORM public.fail('Choose a game week'); END IF;
  IF length(h) NOT BETWEEN 2 AND 40 OR length(a) NOT BETWEEN 2 AND 40 THEN PERFORM public.fail('Enter both team names (2 to 40 characters)'); END IF;
  IF lower(h) = lower(a) THEN PERFORM public.fail('A team cannot play itself'); END IF;
  IF length(v) > 60 OR length(c) > 60 THEN PERFORM public.fail('Venue and competition can be at most 60 characters'); END IF;
  BEGIN k := (p ->> 'kickoff_at')::TIMESTAMPTZ; EXCEPTION WHEN others THEN PERFORM public.fail('Enter the kick-off time'); END;
  IF k IS NULL THEN PERFORM public.fail('Enter the kick-off time'); END IF;
  IF k < w.starts_at OR k >= w.ends_at THEN PERFORM public.fail('Kick-off must fall inside ' || w.name); END IF;
  IF k <= now() THEN PERFORM public.fail('Kick-off must be in the future'); END IF;

  IF p ->> 'id' IS NULL THEN
    INSERT INTO public.fixtures (game_week_id, provider, competition, home_team, away_team, venue, kickoff_at)
    VALUES (w.id, 'manual', c, h, a, v, k) RETURNING id INTO fid;
    PERFORM public.audit(aid, 'fixture.create', fid::TEXT, jsonb_build_object('home', h, 'away', a, 'kickoff_at', k, 'week', w.id));
  ELSE
    SELECT * INTO fx FROM public.fixtures WHERE id = (p ->> 'id')::BIGINT FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.fail('Match not found'); END IF;
    IF fx.status <> 'scheduled' OR fx.kickoff_at <= now() THEN PERFORM public.fail('Only matches that haven''t started can be edited'); END IF;
    IF EXISTS (SELECT 1 FROM public.pool_fixtures pf WHERE pf.fixture_id = fx.id AND now() >= public.pool_lock_at(pf.pool_id)) THEN
      PERFORM public.fail('This match is in a pool that has already locked');
    END IF;
    IF fx.game_week_id <> w.id AND EXISTS (SELECT 1 FROM public.pool_fixtures pf WHERE pf.fixture_id = fx.id) THEN
      PERFORM public.fail('This match is already in a pool, so it cannot move to another game week');
    END IF;
    UPDATE public.fixtures SET game_week_id = w.id, home_team = h, away_team = a, venue = v,
      competition = CASE WHEN p ? 'competition' THEN c ELSE competition END, kickoff_at = k, updated_at = now()
    WHERE id = fx.id;
    fid := fx.id;
    PERFORM public.audit(aid, 'fixture.update', fid::TEXT, jsonb_build_object('before', jsonb_build_object('home', fx.home_team, 'away', fx.away_team, 'kickoff_at', fx.kickoff_at, 'week', fx.game_week_id),
                                                                           'after', jsonb_build_object('home', h, 'away', a, 'kickoff_at', k, 'week', w.id)));
  END IF;
  RETURN (SELECT to_jsonb(f) FROM public.fixtures f WHERE f.id = fid);
END $$;

-- p: { admin_id, game_week_id, fixture_ids: [bigint], levels: [ugx], label? }
-- One pool per chosen entry level, all with the same matches.
CREATE FUNCTION public.api_admin_create_public_pools(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); w public.game_weeks; ids BIGINT[]; lvls BIGINT[]; ok_levels BIGINT[];
        n INT; total INT; lvl BIGINT; pid UUID; made JSONB := '[]'; label TEXT := btrim(coalesce(p ->> 'label', ''));
        cutoff TIMESTAMPTZ := now() + make_interval(mins => public.setting_int('lock_lead_minutes')::INT);
BEGIN
  PERFORM public.require_admin(aid);
  SELECT * INTO w FROM public.game_weeks WHERE id = p ->> 'game_week_id';
  IF NOT FOUND THEN PERFORM public.fail('Choose a game week'); END IF;
  BEGIN
    SELECT coalesce(array_agg(DISTINCT x::BIGINT), '{}') INTO ids FROM jsonb_array_elements_text(coalesce(p -> 'fixture_ids', '[]')) x;
    SELECT coalesce(array_agg(DISTINCT x::BIGINT), '{}') INTO lvls FROM jsonb_array_elements_text(coalesce(p -> 'levels', '[]')) x;
  EXCEPTION WHEN others THEN PERFORM public.fail('Invalid matches or entry levels');
  END;
  SELECT array_agg(x::BIGINT) INTO ok_levels FROM public.settings s, jsonb_array_elements_text(s.value) x WHERE s.key = 'entry_levels';
  IF cardinality(lvls) = 0 THEN PERFORM public.fail('Choose at least one entry level'); END IF;
  IF NOT (lvls <@ ok_levels) THEN PERFORM public.fail('Choose entry levels from the published list'); END IF;
  SELECT count(*) INTO n FROM public.fixtures f WHERE f.id = ANY (ids) AND f.game_week_id = w.id AND f.status = 'scheduled' AND f.kickoff_at > cutoff;
  IF n <> cardinality(ids) THEN PERFORM public.fail('Choose upcoming matches from ' || w.name || ' only'); END IF;
  IF n < public.setting_int('min_fixtures') THEN
    PERFORM public.fail('A public pool needs at least ' || public.setting_int('min_fixtures') || ' matches. You chose ' || n || '.');
  END IF;
  SELECT count(*) INTO total FROM public.fixtures f WHERE f.game_week_id = w.id AND f.status = 'scheduled' AND f.kickoff_at > cutoff;
  IF n < total AND label = '' THEN label := n || ' of ' || total || ' matches'; END IF;
  IF length(label) > 60 THEN PERFORM public.fail('Keep the label to 60 characters'); END IF;
  FOREACH lvl IN ARRAY lvls LOOP
    INSERT INTO public.pools (game_week_id, kind, name, entry_fee_ugx, created_by)
    VALUES (w.id, 'public', w.name || CASE WHEN label <> '' THEN ' · ' || label ELSE '' END || ' · UGX ' || to_char(lvl, 'FM999,999'), lvl, aid)
    RETURNING id INTO pid;
    INSERT INTO public.pool_fixtures (pool_id, fixture_id) SELECT pid, unnest(ids);
    made := made || jsonb_build_array(pid);
  END LOOP;
  PERFORM public.audit(aid, 'pool.create_public', w.id, jsonb_build_object('pools', made, 'levels', to_jsonb(lvls), 'fixtures', n, 'label', label));
  RETURN jsonb_build_object('pools', made);
END $$;

-- p: { admin_id, pool_id, reason }. Gives every entry back in full and closes the pool. The pool must be suspended first.
CREATE FUNCTION public.api_admin_refund_pool(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); pid UUID := public.uid_of(p, 'pool_id'); pl public.pools;
        txn UUID := gen_random_uuid(); n INT; pot BIGINT; counting INT; r RECORD; why TEXT := btrim(coalesce(p ->> 'reason', ''));
BEGIN
  PERFORM public.require_admin(aid);
  IF length(why) < 5 THEN PERFORM public.fail('Give a reason (at least 5 characters)'); END IF;
  SELECT * INTO pl FROM public.pools WHERE id = pid FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.fail('Pool not found'); END IF;
  IF EXISTS (SELECT 1 FROM public.settlements WHERE pool_id = pid) THEN PERFORM public.fail('This pool is already settled'); END IF;
  IF pl.suspended_at IS NULL THEN PERFORM public.fail('Suspend the pool before refunding it'); END IF;
  SELECT count(*) INTO n FROM public.tickets WHERE pool_id = pid;
  pot := public.balance_of('pool:' || pid);
  IF pot <> n * pl.entry_fee_ugx THEN RAISE EXCEPTION 'Pool % balance % does not match % entries', pid, pot, n; END IF;
  SELECT count(*) INTO counting FROM public.pool_fixtures pf JOIN public.fixtures f ON f.id = pf.fixture_id
    WHERE pf.pool_id = pid AND NOT public.fixture_is_void(f.status);
  FOR r IN SELECT user_id FROM public.tickets WHERE pool_id = pid LOOP
    PERFORM public.transfer(txn, 'entry_refund', 'pool:' || pid, 'user:' || r.user_id, pl.entry_fee_ugx, pid, 'Refund: ' || pl.name || ' was cancelled');
    PERFORM public.notify(r.user_id, 'Entry refunded', pl.name || ' was cancelled and your entry was refunded. Reason: ' || why, 'pool.html#' || pid);
  END LOOP;
  INSERT INTO public.settlements (pool_id, kind, entries, pot_ugx, platform_fee_ugx, prize_ugx, top_score, winners, share_ugx, remainder_ugx, counting_fixtures, settled_by, txn_id)
  VALUES (pid, 'refund', n, pot, 0, pot, NULL, 0, 0, 0, counting, aid, txn);
  UPDATE public.pools SET suspended_at = NULL WHERE id = pid;  -- shows as refunded from now on
  PERFORM public.audit(aid, 'pool.refund', pid::TEXT, jsonb_build_object('reason', why, 'entries', n, 'pot', pot));
  RETURN public.pool_json(pid, aid);
END $$;


-- Private pools accept any match that hasn't kicked off (they lock at the first
-- kick-off), the same list the page offers. A ticked match that has started since
-- is reported instead of being dropped quietly.
CREATE OR REPLACE FUNCTION public.api_create_private_pool(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); gid UUID := public.uid_of(p, 'group_id'); g public.groups; fee BIGINT;
        rules JSONB := (SELECT value FROM public.settings WHERE key = 'private_fee'); pid UUID; n INT;
        cutoff TIMESTAMPTZ := now() + make_interval(mins => public.setting_int('lock_lead_minutes')::INT);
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
  IF p -> 'fixture_ids' IS NOT NULL AND n < (SELECT count(DISTINCT x) FROM jsonb_array_elements_text(p -> 'fixture_ids') x) THEN
    PERFORM public.fail('Some of the matches you ticked have already kicked off. Refresh the page and choose again.');
  END IF;
  IF n < coalesce(public.setting_int('min_fixtures_private'), public.setting_int('min_fixtures')) THEN
    PERFORM public.fail('A private pool needs at least ' || coalesce(public.setting_int('min_fixtures_private'), public.setting_int('min_fixtures')) || ' upcoming matches (you chose ' || n || ')');
  END IF;
  PERFORM public.audit(uid, 'pool.create_private', pid::TEXT, jsonb_build_object('group', gid, 'fee', fee, 'fixtures', n));
  RETURN public.pool_json(pid, uid);
END $$;


DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['api_public_settings', 'api_admin_update_settings', 'api_admin_save_game_week', 'api_admin_save_fixture',
                           'api_admin_create_public_pools', 'api_admin_refund_pool', 'api_create_private_pool'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%I(JSONB) FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(JSONB) TO service_role', f);
  END LOOP;
END $$;
