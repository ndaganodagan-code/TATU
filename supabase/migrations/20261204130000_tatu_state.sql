-- TATU: one read that gives the site everything a visitor may see, and an invite-code lookup.
-- Both are read-only and, like every api_* function, callable only by the server (service_role).

-- p: { user_id?: uuid }. Without user_id it returns the public view (public pools and fixtures).
-- Other players' picks are included only after a pool locks, as the rules promise.
CREATE FUNCTION public.api_state(p JSONB) RETURNS JSONB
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
                'settlement', (SELECT to_jsonb(s) - 'txn_id' - 'settled_by' FROM public.settlements s WHERE s.pool_id = pl.id)
              ) ORDER BY pl.created_at), '[]')
              FROM public.pools pl WHERE pl.id = ANY (pool_ids)),
    'tickets', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                  'id', t.id, 'pool_id', t.pool_id, 'mine', t.user_id = uid, 'handle', pr.handle,
                  'correct', t.correct, 'rank', t.rank, 'prize', t.prize_ugx, 'created_at', t.created_at, 'updated_at', t.updated_at,
                  'picks', (SELECT coalesce(jsonb_object_agg(x.fixture_id::TEXT, x.pick), '{}') FROM public.predictions x WHERE x.ticket_id = t.id)
                )), '[]')
                FROM public.tickets t JOIN public.profiles pr ON pr.id = t.user_id
                WHERE t.pool_id = ANY (pool_ids) AND (t.user_id = uid OR now() >= public.pool_lock_at(t.pool_id))),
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

-- Group members now include when they joined.
CREATE OR REPLACE FUNCTION public.api_group(p JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid UUID := public.uid_of(p); g public.groups; m public.group_members;
BEGIN
  SELECT * INTO g FROM public.groups WHERE id = public.uid_of(p, 'group_id');
  SELECT * INTO m FROM public.group_members WHERE group_id = g.id AND user_id = uid;
  IF g.id IS NULL OR m.status IS DISTINCT FROM 'member' THEN PERFORM public.fail('Group not found'); END IF;
  RETURN jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description, 'color', g.color_hex,
    'approval_required', g.approval_required, 'suspended', g.suspended_at IS NOT NULL, 'my_role', m.role,
    'invite_code', g.invite_code,
    'members', (SELECT jsonb_agg(jsonb_build_object('handle', pr.handle, 'name', pr.full_name, 'role', gm.role, 'status', gm.status, 'joined_at', gm.joined_at,
                  'user_id', CASE WHEN m.role = 'owner' THEN gm.user_id END) ORDER BY gm.role DESC, gm.joined_at)
                FROM public.group_members gm JOIN public.profiles pr ON pr.id = gm.user_id
                WHERE gm.group_id = g.id AND (gm.status = 'member' OR m.role = 'owner') AND gm.status <> 'removed'),
    'pools', public.api_pools(jsonb_build_object('user_id', uid, 'group_id', g.id)));
END $$;

-- p: { code, user_id?: uuid }. Lets someone with an invite link see which group it is before joining.
CREATE FUNCTION public.api_group_preview(p JSONB) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('group', (
    SELECT jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description, 'color', g.color_hex,
      'approval_required', g.approval_required,
      'members', (SELECT count(*) FROM public.group_members x WHERE x.group_id = g.id AND x.status = 'member'),
      'my_status', (SELECT x.status FROM public.group_members x WHERE x.group_id = g.id AND x.user_id = public.uid_of(p)))
    FROM public.groups g WHERE g.invite_code = upper(btrim(coalesce(p ->> 'code', ''))) AND g.suspended_at IS NULL))
$$;

REVOKE ALL ON FUNCTION public.api_state(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.api_group_preview(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.api_group(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_state(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.api_group(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.api_group_preview(JSONB) TO service_role;
