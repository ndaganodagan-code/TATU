-- TATU: leaderboards with points (other players' picks stay private), group
-- settings for owners, admin player/group/report tools, and automatic results.
-- Only CREATE / CREATE OR REPLACE and settings rows; nothing is dropped.

-- Results from the feed confirm themselves this many minutes after kick-off
-- (0 turns automatic results off). Pools whose results are all in then settle.
INSERT INTO public.settings (key, value) VALUES ('auto_results_minutes', '180') ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------- leaderboard
-- Standings for a locked pool: handle, points (correct picks) and rank. No picks.
-- Settled pools use the stored final scores; others use live and unconfirmed results.
CREATE FUNCTION public.pool_board(pid UUID, viewer UUID) RETURNS JSONB
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('ticket_id', b.ticket_id, 'handle', b.handle, 'mine', b.user_id = viewer,
           'points', b.points, 'rank', b.rk, 'prize', b.prize, 'created_at', b.created_at) ORDER BY b.rk, b.created_at), '[]')
  FROM (
    SELECT ts.ticket_id, ts.user_id, pr.handle, t.created_at, t.prize_ugx AS prize,
           CASE WHEN st.kind = 'payout' THEN coalesce(t.correct, ts.correct) ELSE ts.correct END AS points,
           CASE WHEN st.kind = 'payout' AND t.rank IS NOT NULL THEN t.rank
                ELSE rank() OVER (ORDER BY ts.correct DESC) END::INT AS rk
    FROM public.ticket_scores(pid, NOT EXISTS (SELECT 1 FROM public.settlements x WHERE x.pool_id = pid AND x.kind = 'payout')) ts
    JOIN public.tickets t ON t.id = ts.ticket_id
    JOIN public.profiles pr ON pr.id = ts.user_id
    LEFT JOIN public.settlements st ON st.pool_id = pid
  ) b
$$;

-- How everyone picked, as totals per match (never who picked what).
CREATE FUNCTION public.pool_pick_counts(pid UUID) RETURNS JSONB
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(jsonb_object_agg(x.fixture_id::TEXT, x.c), '{}') FROM (
    SELECT pr.fixture_id, jsonb_build_object('H', count(*) FILTER (WHERE pr.pick = 'H'), 'D', count(*) FILTER (WHERE pr.pick = 'D'), 'A', count(*) FILTER (WHERE pr.pick = 'A')) AS c
    FROM public.predictions pr JOIN public.tickets t ON t.id = pr.ticket_id WHERE t.pool_id = pid GROUP BY pr.fixture_id) x
$$;

-- The site's state now carries only the viewer's own tickets, plus standings and pick totals once a pool locks.
CREATE OR REPLACE FUNCTION public.api_state(p JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); pool_ids UUID[];
BEGIN
  IF uid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = uid) THEN uid := NULL; END IF;
  SELECT coalesce(array_agg(pl.id), '{}') INTO pool_ids
  FROM public.pools pl JOIN public.game_weeks w ON w.id = pl.game_week_id
  WHERE w.ends_at > now() - interval '21 days'
    AND (pl.kind = 'public' OR (uid IS NOT NULL AND public.can_see_pool(pl.id, uid)));

  RETURN jsonb_build_object(
    'server_time', now(),
    'me', CASE WHEN uid IS NULL THEN NULL ELSE public.api_me(jsonb_build_object('user_id', uid)) END,
    'weeks', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'starts_at', w.starts_at, 'ends_at', w.ends_at) ORDER BY w.starts_at), '[]')
              FROM public.game_weeks w WHERE w.ends_at > now() - interval '35 days'),
    'fixtures', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'id', f.id, 'ref', f.provider_ref, 'provider', f.provider, 'week', f.game_week_id, 'league', f.competition,
                   'home', f.home_team, 'away', f.away_team, 'venue', f.venue, 'kickoff_at', f.kickoff_at,
                   'status', f.status, 'note', f.status_note,
                   'live', CASE WHEN f.status = 'live' THEN jsonb_build_object('home', f.live_home, 'away', f.live_away, 'minute', f.live_minute) END,
                   'result', CASE WHEN f.home_goals IS NOT NULL THEN jsonb_build_object('home', f.home_goals, 'away', f.away_goals,
                               'source', f.result_source, 'confirmed_at', f.result_confirmed_at) END
                 ) ORDER BY f.kickoff_at, f.id), '[]')
                 FROM public.fixtures f JOIN public.game_weeks w ON w.id = f.game_week_id
                 WHERE w.ends_at > now() - interval '35 days'
                    OR f.id IN (SELECT pf.fixture_id FROM public.pool_fixtures pf WHERE pf.pool_id = ANY (pool_ids))),
    'pools', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id', pl.id, 'name', pl.name, 'kind', pl.kind, 'group_id', pl.group_id, 'week', pl.game_week_id,
                'entry_fee', pl.entry_fee_ugx, 'suspended', pl.suspended_at IS NOT NULL, 'created_at', pl.created_at, 'created_by', pl.created_by,
                'entries', (SELECT count(*) FROM public.tickets t WHERE t.pool_id = pl.id),
                'fixture_ids', (SELECT coalesce(jsonb_agg(pf.fixture_id ORDER BY pf.fixture_id), '[]') FROM public.pool_fixtures pf WHERE pf.pool_id = pl.id),
                'settlement', (SELECT to_jsonb(s) - 'txn_id' - 'settled_by' FROM public.settlements s WHERE s.pool_id = pl.id),
                'board', CASE WHEN now() >= public.pool_lock_at(pl.id) THEN public.pool_board(pl.id, uid) END,
                'pick_counts', CASE WHEN now() >= public.pool_lock_at(pl.id) THEN public.pool_pick_counts(pl.id) END
              ) ORDER BY pl.created_at), '[]')
              FROM public.pools pl WHERE pl.id = ANY (pool_ids)),
    'tickets', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                  'id', t.id, 'pool_id', t.pool_id, 'mine', t.user_id = uid, 'handle', pr.handle,
                  'correct', t.correct, 'rank', t.rank, 'prize', t.prize_ugx, 'created_at', t.created_at, 'updated_at', t.updated_at,
                  'picks', (SELECT coalesce(jsonb_object_agg(x.fixture_id::TEXT, x.pick), '{}') FROM public.predictions x WHERE x.ticket_id = t.id)
                )), '[]')
                FROM public.tickets t JOIN public.profiles pr ON pr.id = t.user_id
                WHERE t.pool_id = ANY (pool_ids) AND t.user_id = uid),
    'groups', CASE WHEN uid IS NULL THEN '[]'::JSONB ELSE (
                SELECT coalesce(jsonb_agg(
                  CASE WHEN m.status = 'member' THEN public.api_group(jsonb_build_object('user_id', uid, 'group_id', g.id)) - 'pools'
                       ELSE jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description, 'color', g.color_hex,
                              'approval_required', g.approval_required, 'suspended', g.suspended_at IS NOT NULL, 'my_role', m.role, 'members', '[]'::JSONB) END
                  || jsonb_build_object('my_status', m.status, 'created_at', g.created_at,
                       'owner_handle', (SELECT o.handle FROM public.profiles o WHERE o.id = g.owner_id))
                  ORDER BY g.name), '[]')
                FROM public.group_members m JOIN public.groups g ON g.id = m.group_id
                WHERE m.user_id = uid AND m.status <> 'removed') END,
    'wallet', CASE WHEN uid IS NULL THEN NULL ELSE public.api_wallet(jsonb_build_object('user_id', uid, 'limit', 100)) END,
    'notifications', CASE WHEN uid IS NULL THEN '[]'::JSONB ELSE (
                SELECT coalesce(jsonb_agg(n ORDER BY n.id DESC), '[]') FROM (
                  SELECT id, title, body, link, read_at, created_at FROM public.notifications WHERE user_id = uid ORDER BY id DESC LIMIT 50) n) END);
END $$;

-- ---------------------------------------------------------------- group settings
-- p: { user_id, group_id, name?, description?, approval_required? }. Owner only.
CREATE FUNCTION public.api_update_group(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); gid UUID := public.uid_of(p, 'group_id'); g public.groups; nm TEXT; ds TEXT;
BEGIN
  PERFORM public.active_player(uid);
  SELECT * INTO g FROM public.groups WHERE id = gid AND owner_id = uid FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.fail('Only the group owner can change settings'); END IF;
  nm := CASE WHEN p ? 'name' THEN btrim(coalesce(p ->> 'name', '')) ELSE g.name END;
  ds := CASE WHEN p ? 'description' THEN btrim(coalesce(p ->> 'description', '')) ELSE g.description END;
  IF length(nm) NOT BETWEEN 3 AND 40 THEN PERFORM public.fail('Group name must be 3 to 40 characters'); END IF;
  IF length(ds) > 160 THEN PERFORM public.fail('Keep the description under 160 characters'); END IF;
  UPDATE public.groups SET name = nm, description = ds,
    approval_required = CASE WHEN p ? 'approval_required' THEN (p ->> 'approval_required')::BOOLEAN ELSE approval_required END
  WHERE id = gid;
  PERFORM public.audit(uid, 'group.update', gid::TEXT, jsonb_build_object('name', nm, 'description', ds, 'approval_required', p -> 'approval_required'));
  RETURN public.api_group(jsonb_build_object('user_id', uid, 'group_id', gid));
END $$;

-- ---------------------------------------------------------------- admin: groups and reports
CREATE FUNCTION public.api_admin_groups(p JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.require_admin(public.uid_of(p, 'admin_id'));
  RETURN jsonb_build_object(
    'groups', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description, 'color', g.color_hex,
                 'invite_code', g.invite_code, 'approval_required', g.approval_required, 'suspended', g.suspended_at IS NOT NULL, 'created_at', g.created_at,
                 'owner', (SELECT jsonb_build_object('name', o.full_name, 'handle', o.handle) FROM public.profiles o WHERE o.id = g.owner_id),
                 'members', (SELECT count(*) FROM public.group_members m WHERE m.group_id = g.id AND m.status = 'member'),
                 'pools', (SELECT count(*) FROM public.pools pl WHERE pl.group_id = g.id)) ORDER BY g.created_at DESC), '[]')
               FROM (SELECT * FROM public.groups ORDER BY created_at DESC LIMIT 300) g),
    'reports', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'target_type', r.target_type, 'target_id', r.target_id, 'reason', r.reason,
                 'created_at', r.created_at, 'resolved_at', r.resolved_at,
                 'reporter', (SELECT jsonb_build_object('name', u.full_name, 'handle', u.handle) FROM public.profiles u WHERE u.id = r.reporter_id),
                 'target_name', CASE WHEN r.target_type = 'group' THEN (SELECT g.name FROM public.groups g WHERE g.id::TEXT = r.target_id) END) ORDER BY r.resolved_at IS NOT NULL, r.created_at DESC), '[]')
               FROM (SELECT * FROM public.reports ORDER BY created_at DESC LIMIT 200) r));
END $$;

-- p: { admin_id, group_id, suspended }
CREATE FUNCTION public.api_admin_set_group_suspended(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); gid UUID := public.uid_of(p, 'group_id'); g public.groups; on_ BOOLEAN := coalesce((p ->> 'suspended')::BOOLEAN, true);
BEGIN
  PERFORM public.require_admin(aid);
  UPDATE public.groups SET suspended_at = CASE WHEN on_ THEN coalesce(suspended_at, now()) END WHERE id = gid RETURNING * INTO g;
  IF NOT FOUND THEN PERFORM public.fail('Group not found'); END IF;
  PERFORM public.notify(g.owner_id, g.name || CASE WHEN on_ THEN ' was suspended' ELSE ' is active again' END,
    CASE WHEN on_ THEN 'An administrator suspended this group after a review. Contact support if you think this is wrong.' ELSE 'An administrator restored this group.' END, 'group.html#' || g.id);
  PERFORM public.audit(aid, CASE WHEN on_ THEN 'group.suspend' ELSE 'group.unsuspend' END, gid::TEXT);
  RETURN jsonb_build_object('id', g.id, 'suspended', g.suspended_at IS NOT NULL);
END $$;

-- p: { admin_id, report_id, action: 'dismiss' | 'suspend' }. Suspend also suspends the reported group.
CREATE FUNCTION public.api_admin_resolve_report(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id'); r public.reports;
BEGIN
  PERFORM public.require_admin(aid);
  IF p ->> 'action' NOT IN ('dismiss', 'suspend') THEN PERFORM public.fail('Choose dismiss or suspend'); END IF;
  SELECT * INTO r FROM public.reports WHERE id = (p ->> 'report_id')::BIGINT FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.fail('Report not found'); END IF;
  IF r.resolved_at IS NOT NULL THEN PERFORM public.fail('This report is already resolved'); END IF;
  IF p ->> 'action' = 'suspend' THEN
    IF r.target_type <> 'group' THEN PERFORM public.fail('Only group reports can suspend from here'); END IF;
    PERFORM public.api_admin_set_group_suspended(jsonb_build_object('admin_id', aid, 'group_id', r.target_id, 'suspended', true));
  END IF;
  UPDATE public.reports SET resolved_at = now(), resolved_by = aid WHERE id = r.id;
  PERFORM public.audit(aid, 'report.' || (p ->> 'action'), r.id::TEXT, jsonb_build_object('target', r.target_id));
  RETURN jsonb_build_object('id', r.id, 'resolved', true);
END $$;

-- ---------------------------------------------------------------- settlement, shared by admins and automatic results
CREATE FUNCTION public.settle_pool(pid UUID, actor UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pl public.pools; txn UUID := gen_random_uuid(); n INT; pot BIGINT; fee BIGINT; prize BIGINT; counting INT; top INT; winners INT;
        share BIGINT := 0; rem BIGINT := 0; k TEXT; r RECORD;
BEGIN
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
      PERFORM public.notify(r.user_id, 'Entry refunded', pl.name || ' was refunded because every match was void.', 'pool.html#' || pid);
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
        PERFORM public.notify(r.user_id, 'You won!', 'Top score in ' || pl.name || ' with ' || r.correct || ' points. ' || share || ' UGX simulated prize added.', 'results.html#' || pid);
      ELSE
        PERFORM public.notify(r.user_id, 'Results are in', 'You got ' || r.correct || ' points in ' || pl.name || '.', 'results.html#' || pid);
      END IF;
    END LOOP;
    PERFORM public.transfer(txn, 'remainder', 'pool:' || pid, 'platform', fee + rem, pid, 'Fee and indivisible remainder: ' || pl.name);
  END IF;

  INSERT INTO public.settlements (pool_id, kind, entries, pot_ugx, platform_fee_ugx, prize_ugx, top_score, winners, share_ugx, remainder_ugx, counting_fixtures, settled_by, txn_id)
  VALUES (pid, k, n, pot, fee, prize, top, coalesce(winners, 0), share, rem, counting, actor, txn);
  PERFORM public.audit(actor, CASE WHEN actor IS NULL THEN 'pool.auto_settle' ELSE 'pool.settle' END, pid::TEXT,
                       jsonb_build_object('kind', k, 'pot', pot, 'winners', winners, 'share', share, 'remainder', rem));
  RETURN (SELECT to_jsonb(s) FROM public.settlements s WHERE s.pool_id = pid);
END $$;

CREATE OR REPLACE FUNCTION public.api_admin_settle_pool(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid UUID := public.uid_of(p, 'admin_id');
BEGIN
  PERFORM public.require_admin(aid);
  RETURN public.settle_pool(public.uid_of(p, 'pool_id'), aid);
END $$;

-- Called by the server after every feed sync. Confirms feed results that have
-- stood for auto_results_minutes after kick-off with no mismatch, then settles
-- every pool whose results are all confirmed. Admin-entered results and void
-- statuses are never touched. A settled pool can still be reversed by an admin.
CREATE FUNCTION public.api_auto_results(p JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE mins INT := coalesce(public.setting_int('auto_results_minutes'), 0); confirmed INT := 0; settled INT := 0; failed INT := 0; pid UUID;
BEGIN
  IF mins <= 0 THEN RETURN jsonb_build_object('enabled', false); END IF;
  WITH c AS (
    UPDATE public.fixtures f SET result_confirmed_at = now(), updated_at = now()
    WHERE f.status = 'final' AND f.result_confirmed_at IS NULL AND f.home_goals IS NOT NULL
      AND coalesce(f.result_source, '') <> 'admin' AND NOT f.provider_mismatch
      AND f.kickoff_at < now() - make_interval(mins => mins)
    RETURNING f.id)
  SELECT count(*) INTO confirmed FROM c;
  IF confirmed > 0 THEN PERFORM public.audit(NULL, 'fixture.auto_confirm', NULL, jsonb_build_object('count', confirmed)); END IF;
  FOR pid IN SELECT pl.id FROM public.pools pl
             WHERE NOT EXISTS (SELECT 1 FROM public.settlements s WHERE s.pool_id = pl.id) AND pl.suspended_at IS NULL
               AND public.pool_state(pl.id) = 'review' LOOP
    BEGIN
      PERFORM public.settle_pool(pid, NULL);
      settled := settled + 1;
    EXCEPTION WHEN others THEN failed := failed + 1;
    END;
  END LOOP;
  RETURN jsonb_build_object('enabled', true, 'confirmed', confirmed, 'settled', settled, 'failed', failed);
END $$;

-- Settings: automatic results can be changed from the admin page.
CREATE OR REPLACE FUNCTION public.api_public_settings(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_object_agg(key, value), '{}') FROM public.settings
  WHERE key IN ('min_fixtures', 'min_fixtures_private', 'lock_lead_minutes', 'platform_fee_bps', 'top_up_amount',
                'starting_balance', 'max_balance', 'entry_levels', 'private_fee', 'min_age', 'auto_results_minutes')
$$;

CREATE OR REPLACE FUNCTION public.api_admin_update_settings(p JSONB) RETURNS JSONB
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
      ('top_up_amount', 1000, 500000, 'Play money top-up'),
      ('auto_results_minutes', 0, 2880, 'Automatic results delay (minutes)')) AS x(sk, lo, hi, label) WHERE x.sk = k;
    IF label IS NULL THEN PERFORM public.fail('The setting ' || k || ' cannot be changed here'); END IF;
    IF raw IS NULL OR raw !~ '^[0-9]+$' THEN PERFORM public.fail(label || ' must be a whole number'); END IF;
    val := raw::BIGINT;
    IF val < lo OR val > hi THEN PERFORM public.fail(label || ' must be between ' || lo || ' and ' || hi); END IF;
    IF k = 'auto_results_minutes' AND val BETWEEN 1 AND 119 THEN PERFORM public.fail('Automatic results need at least 120 minutes after kick-off, or 0 to turn them off'); END IF;
    INSERT INTO public.settings (key, value) VALUES (k, to_jsonb(val)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
    changed := changed || jsonb_build_object(k, val);
    label := NULL;
  END LOOP;
  PERFORM public.audit(aid, 'settings.update', 'settings', changed);
  RETURN public.api_public_settings('{}');
END $$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['api_state', 'api_update_group', 'api_admin_groups', 'api_admin_set_group_suspended', 'api_admin_resolve_report',
                           'api_admin_settle_pool', 'api_auto_results', 'api_public_settings', 'api_admin_update_settings'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%I(JSONB) FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(JSONB) TO service_role', f);
  END LOOP;
  REVOKE ALL ON FUNCTION public.settle_pool(UUID, UUID) FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON FUNCTION public.pool_board(UUID, UUID) FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON FUNCTION public.pool_pick_counts(UUID) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.settle_pool(UUID, UUID) TO service_role;
  GRANT EXECUTE ON FUNCTION public.pool_board(UUID, UUID) TO service_role;
  GRANT EXECUTE ON FUNCTION public.pool_pick_counts(UUID) TO service_role;
END $$;
