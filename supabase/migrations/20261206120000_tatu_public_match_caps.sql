-- TATU: public pools at UGX 20,000 use only 10 matches and at UGX 50,000 only 5.
-- The other entry levels keep every match in the week. The matches used are the
-- earliest kick-offs. Existing pools are not changed; only new pools follow this.
-- Only CREATE OR REPLACE and a settings row; nothing is dropped.

INSERT INTO public.settings (key, value) VALUES ('public_match_caps', '{"20000": 10, "50000": 5}')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

-- How many matches a public pool at this entry level uses (NULL = no cap).
CREATE OR REPLACE FUNCTION public.public_match_cap(lvl BIGINT) RETURNS INT
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT nullif((value ->> lvl::TEXT)::INT, 0) FROM public.settings WHERE key = 'public_match_caps'
$$;
REVOKE ALL ON FUNCTION public.public_match_cap(BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_match_cap(BIGINT) TO service_role;

-- ---------------------------------------------------------------- automatic public pools from the feed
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
        SELECT pid, id FROM public.fixtures WHERE game_week_id = w.id AND status = 'scheduled' AND kickoff_at > cutoff
        ORDER BY kickoff_at, id LIMIT public.public_match_cap(lvl);
      pools_made := pools_made + 1;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('fixtures_created', created, 'fixtures_seen', jsonb_array_length(coalesce(p -> 'fixtures', '[]')), 'pools_created', pools_made);
END $$;

-- ---------------------------------------------------------------- admin-made public pools
CREATE OR REPLACE FUNCTION public.api_admin_create_public_pools(p JSONB) RETURNS JSONB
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
    INSERT INTO public.pool_fixtures (pool_id, fixture_id)
      SELECT pid, f.id FROM public.fixtures f WHERE f.id = ANY (ids)
      ORDER BY f.kickoff_at, f.id LIMIT public.public_match_cap(lvl);
    made := made || jsonb_build_array(pid);
  END LOOP;
  PERFORM public.audit(aid, 'pool.create_public', w.id, jsonb_build_object('pools', made, 'levels', to_jsonb(lvls), 'fixtures', n, 'label', label));
  RETURN jsonb_build_object('pools', made);
END $$;

-- ---------------------------------------------------------------- settings the site reads
CREATE OR REPLACE FUNCTION public.api_public_settings(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_object_agg(key, value), '{}') FROM public.settings
  WHERE key IN ('min_fixtures', 'min_fixtures_private', 'lock_lead_minutes', 'platform_fee_bps', 'top_up_amount',
                'starting_balance', 'max_balance', 'entry_levels', 'private_fee', 'min_age', 'auto_results_minutes', 'public_match_caps')
$$;
