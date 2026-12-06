-- TATU: store each fixture's matchday (the competition's own round: Premier League
-- matchweek, La Liga jornada, Serie A giornata...) so the home page can show only
-- results from each league's current match week. Additive: one nullable column, a
-- helper, and CREATE OR REPLACE of api_sync_fixtures and api_state (unchanged apart
-- from the matchday lines). Existing fixtures get their matchday on the next sync.

ALTER TABLE public.fixtures ADD COLUMN IF NOT EXISTS matchday SMALLINT CHECK (matchday > 0);

-- Matchday from a feed fixture: a positive whole number, otherwise NULL (knockout ties, old feeds).
CREATE OR REPLACE FUNCTION public.feed_matchday(f JSONB) RETURNS SMALLINT
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN jsonb_typeof(f -> 'matchday') = 'number' AND (f ->> 'matchday') ~ '^[0-9]{1,4}$' AND (f ->> 'matchday')::INT > 0
              THEN (f ->> 'matchday')::SMALLINT END
$$;
REVOKE ALL ON FUNCTION public.feed_matchday(JSONB) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------- feed sync: also stores matchday
CREATE OR REPLACE FUNCTION public.api_sync_fixtures(p JSONB) RETURNS JSONB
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
      INSERT INTO public.fixtures (game_week_id, provider, provider_ref, competition, matchday, home_team, away_team, venue, kickoff_at, status, status_note)
      VALUES (f ->> 'gwId', coalesce(p ->> 'provider', 'provider'), f ->> 'providerRef', coalesce(f ->> 'league', ''), public.feed_matchday(f), f ->> 'home', f ->> 'away',
              coalesce(f ->> 'venue', ''), to_timestamp((f ->> 'kickoff')::BIGINT / 1000.0), st, coalesce(f ->> 'statusNote', ''))
      RETURNING * INTO fx;
      created := created + 1;
    ELSE
      UPDATE public.fixtures SET
        status = CASE WHEN result_confirmed_at IS NOT NULL OR source_locked(fx) THEN status ELSE st END,
        status_note = coalesce(f ->> 'statusNote', status_note),
        matchday = coalesce(public.feed_matchday(f), matchday),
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

  -- Standard public pools per week that has enough upcoming matches and no feed-made public
  -- pools yet. Levels with a match limit (UGX 20,000 / 50,000) are left for the admin.
  FOR w IN SELECT gw.id, gw.name FROM public.game_weeks gw
           WHERE gw.ends_at > now() AND NOT EXISTS (SELECT 1 FROM public.pools pl WHERE pl.game_week_id = gw.id AND pl.kind = 'public' AND pl.created_by IS NULL) LOOP
    SELECT count(*) INTO n FROM public.fixtures WHERE game_week_id = w.id AND status = 'scheduled' AND kickoff_at > cutoff;
    CONTINUE WHEN n < public.setting_int('min_fixtures');
    FOR lvl IN SELECT x::BIGINT FROM public.settings s, jsonb_array_elements_text(s.value) x
               WHERE s.key = 'entry_levels' AND public.public_match_cap(x::BIGINT) IS NULL LOOP
      INSERT INTO public.pools (game_week_id, kind, name, entry_fee_ugx) VALUES (w.id, 'public', w.name || ' · UGX ' || to_char(lvl, 'FM999,999'), lvl) RETURNING id INTO pid;
      INSERT INTO public.pool_fixtures (pool_id, fixture_id)
        SELECT pid, id FROM public.fixtures WHERE game_week_id = w.id AND status = 'scheduled' AND kickoff_at > cutoff;
      pools_made := pools_made + 1;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('fixtures_created', created, 'fixtures_seen', jsonb_array_length(coalesce(p -> 'fixtures', '[]')), 'pools_created', pools_made);
END $$;


-- ---------------------------------------------------------------- site state: also returns matchday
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
                   'id', f.id, 'ref', f.provider_ref, 'provider', f.provider, 'week', f.game_week_id, 'league', f.competition, 'matchday', f.matchday,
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

