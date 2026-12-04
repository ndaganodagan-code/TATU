-- Private pools: the group owner ticks the matches, with at least 10 (public pools keep 20).
INSERT INTO public.settings (key, value) VALUES ('min_fixtures_private', '10')
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

CREATE OR REPLACE FUNCTION public.api_create_private_pool(p JSONB) RETURNS JSONB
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
  IF n < coalesce(public.setting_int('min_fixtures_private'), public.setting_int('min_fixtures')) THEN
    PERFORM public.fail('A private pool needs at least ' || coalesce(public.setting_int('min_fixtures_private'), public.setting_int('min_fixtures')) || ' upcoming matches (you chose ' || n || ')');
  END IF;
  PERFORM public.audit(uid, 'pool.create_private', pid::TEXT, jsonb_build_object('group', gid, 'fee', fee, 'fixtures', n));
  RETURN public.pool_json(pid, uid);
END $$;

REVOKE ALL ON FUNCTION public.api_create_private_pool(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_create_private_pool(JSONB) TO service_role;
