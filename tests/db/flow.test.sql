-- End-to-end test of the TATU database logic. Run against a fresh database:
--   psql -f tests/db/supabase-stub.sql -f supabase/migrations/*.sql -f tests/db/flow.test.sql
\set ON_ERROR_STOP 1
CREATE FUNCTION pg_temp.expect_fail(q TEXT, needle TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE q; RAISE EXCEPTION 'expected failure containing "%" but it succeeded: %', needle, q;
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT ILIKE '%' || needle || '%' THEN RAISE EXCEPTION 'wrong error: % (wanted %)', SQLERRM, needle; END IF;
END $$;
CREATE FUNCTION pg_temp.eq(a ANYELEMENT, b ANYELEMENT, what TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN IF a IS DISTINCT FROM b THEN RAISE EXCEPTION '% : got %, expected %', what, a, b; END IF; END $$;

-- players
INSERT INTO auth.users (id, phone) SELECT ('00000000-0000-0000-0000-00000000000' || i)::UUID, '+25677000000' || i FROM generate_series(1, 5) i;
SELECT public.api_register(jsonb_build_object('user_id', '00000000-0000-0000-0000-00000000000' || i, 'full_name', 'Player ' || i,
  'phone', '+25677000000' || i, 'date_of_birth', '1995-05-0' || i, 'district', 'Kampala')) FROM generate_series(1, 4) i;
SELECT pg_temp.eq((public.api_me('{"user_id":"00000000-0000-0000-0000-000000000001"}') ->> 'balance')::BIGINT, 100000::BIGINT, 'starting balance');
SELECT pg_temp.expect_fail($q$ SELECT public.api_register('{"user_id":"00000000-0000-0000-0000-000000000005","full_name":"Kid","phone":"+256770000005","date_of_birth":"2015-01-01"}') $q$, 'or older');
SELECT pg_temp.expect_fail($q$ SELECT public.api_register('{"user_id":"00000000-0000-0000-0000-000000000005","full_name":"Dup","phone":"+256770000001","date_of_birth":"1990-01-01"}') $q$, 'already exists');
UPDATE public.profiles SET role = 'admin' WHERE id = '00000000-0000-0000-0000-000000000004';

-- feed: one week with 22 matches starting tomorrow
SELECT public.api_sync_fixtures(jsonb_build_object('provider', 'test',
  'game_weeks', jsonb_build_array(jsonb_build_object('id', 'w20990101', 'name', 'Test week',
     'startsAt', (extract(epoch FROM now() - interval '1 day') * 1000)::BIGINT, 'endsAt', (extract(epoch FROM now() + interval '6 days') * 1000)::BIGINT)),
  'fixtures', (SELECT jsonb_agg(jsonb_build_object('providerRef', 't:' || i, 'gwId', 'w20990101', 'league', 'Test League', 'home', 'Home ' || i, 'away', 'Away ' || i,
     'kickoff', (extract(epoch FROM now() + interval '1 day' + i * interval '10 minutes') * 1000)::BIGINT, 'status', 'scheduled')) FROM generate_series(1, 22) i))) AS sync \gset
SELECT pg_temp.eq((:'sync'::JSONB ->> 'pools_created')::INT, 4, 'four public pools (UGX 20,000 and 50,000 are left for the admin)');
SELECT pg_temp.eq((:'sync'::JSONB ->> 'fixtures_created')::INT, 22, 'fixtures created');
SELECT pg_temp.eq((SELECT count(*) FROM public.pool_fixtures pf JOIN public.pools pl ON pl.id = pf.pool_id WHERE pl.entry_fee_ugx = 10000)::INT, 22, 'UGX 10,000 pool uses every match');
SELECT pg_temp.eq((SELECT count(*) FROM public.pools WHERE entry_fee_ugx IN (20000, 50000))::INT, 0, 'feed makes no UGX 20,000 or 50,000 pool');
SELECT id AS pool FROM public.pools WHERE entry_fee_ugx = 5000 \gset
SELECT pg_temp.eq(public.pool_state(:'pool'), 'open', 'state open');

-- picks: player 1 all H, player 2 all H (tie), player 3 all A
SELECT jsonb_object_agg(f.id, 'H') AS all_h, jsonb_object_agg(f.id, 'A') AS all_a FROM public.pool_fixtures pf JOIN public.fixtures f ON f.id = pf.fixture_id WHERE pf.pool_id = :'pool' \gset
SELECT public.api_enter_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000001', 'pool_id', :'pool', 'picks', :'all_h'::JSONB));
SELECT public.api_enter_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'pool_id', :'pool', 'picks', :'all_a'::JSONB)) AS t2 \gset
SELECT public.api_enter_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000003', 'pool_id', :'pool', 'picks', :'all_a'::JSONB));
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_enter_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000001', 'pool_id', %L, 'picks', %L::JSONB)) $q$, :'pool', :'all_h'), 'already have a ticket');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_enter_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000004', 'pool_id', %L, 'picks', '{}'::JSONB)) $q$, :'pool'), 'every match');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_enter_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000004', 'pool_id', %L, 'picks', '{"1":"X"}'::JSONB)) $q$, :'pool'), 'H, D or A');
-- player 2 changes their mind to all H
SELECT public.api_update_ticket(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'ticket_id', :'t2'::JSONB ->> 'ticket_id', 'picks', :'all_h'::JSONB));
SELECT pg_temp.eq((public.api_me('{"user_id":"00000000-0000-0000-0000-000000000001"}') ->> 'balance')::BIGINT, 95000::BIGINT, 'balance after entry');
SELECT pg_temp.eq(public.balance_of('pool:' || :'pool'), 15000::BIGINT, 'pot');

-- weekly limit and break
UPDATE public.profiles SET weekly_limit_ugx = 6000 WHERE id = '00000000-0000-0000-0000-000000000001';
SELECT id AS pool2 FROM public.pools WHERE entry_fee_ugx = 2000 \gset
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_enter_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000001', 'pool_id', %L, 'picks', %L::JSONB)) $q$, :'pool2', :'all_h'), 'weekly limit');
SELECT public.api_take_break('{"user_id":"00000000-0000-0000-0000-000000000003","days":2}');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_enter_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000003', 'pool_id', %L, 'picks', %L::JSONB)) $q$, :'pool2', :'all_h'), 'on a break');

-- matches are played: kick-offs move into the past, results arrive, one match is postponed
UPDATE public.fixtures SET kickoff_at = now() - interval '3 hours' WHERE game_week_id = 'w20990101';
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_update_ticket(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'ticket_id', %L, 'picks', %L::JSONB)) $q$, :'t2'::JSONB ->> 'ticket_id', :'all_a'), 'locked');
SELECT pg_temp.expect_fail($q$ DELETE FROM public.predictions $q$, 'locked');
SELECT public.api_sync_fixtures(jsonb_build_object('provider', 'test', 'fixtures', (SELECT jsonb_agg(jsonb_build_object('providerRef', 't:' || i, 'gwId', 'w20990101', 'home', 'Home ' || i, 'away', 'Away ' || i,
     'kickoff', 0, 'status', CASE WHEN i = 22 THEN 'postponed' ELSE 'final' END,
     'result90', CASE WHEN i <= 15 THEN '{"home":2,"away":0}'::JSONB WHEN i < 22 THEN '{"home":0,"away":1}'::JSONB END)) FROM generate_series(1, 22) i)));
SELECT pg_temp.eq(public.pool_state(:'pool'), 'live', 'live until results confirmed');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_settle_pool(jsonb_build_object('admin_id', '00000000-0000-0000-0000-000000000004', 'pool_id', %L)) $q$, :'pool'), 'not ready');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_settle_pool(jsonb_build_object('admin_id', '00000000-0000-0000-0000-000000000001', 'pool_id', %L)) $q$, :'pool'), 'Admins only');
SELECT public.api_admin_confirm_result(jsonb_build_object('admin_id', '00000000-0000-0000-0000-000000000004', 'fixture_id', id)) FROM public.fixtures WHERE status = 'final';
SELECT pg_temp.eq(public.pool_state(:'pool'), 'review', 'ready for review');

-- settle: players 1 and 2 tie on 15, 15000 split 7500 each
SELECT public.api_admin_settle_pool(jsonb_build_object('admin_id', '00000000-0000-0000-0000-000000000004', 'pool_id', :'pool')) AS s \gset
SELECT pg_temp.eq((:'s'::JSONB ->> 'winners')::INT, 2, 'two winners');
SELECT pg_temp.eq((:'s'::JSONB ->> 'top_score')::INT, 15, 'top score');
SELECT pg_temp.eq((:'s'::JSONB ->> 'share_ugx')::BIGINT, 7500::BIGINT, 'share');
SELECT pg_temp.eq((:'s'::JSONB ->> 'counting_fixtures')::INT, 21, 'void match excluded');
SELECT pg_temp.eq((public.api_me('{"user_id":"00000000-0000-0000-0000-000000000001"}') ->> 'balance')::BIGINT, 102500::BIGINT, 'winner balance');
SELECT pg_temp.eq(public.balance_of('pool:' || :'pool'), 0::BIGINT, 'pot emptied');
SELECT pg_temp.eq(public.pool_state(:'pool'), 'settled', 'settled');
SELECT pg_temp.eq((SELECT sum(amount_ugx) FROM public.ledger_entries)::BIGINT, 0::BIGINT, 'ledger sums to zero');

-- reversal restores the pot, settle again
SELECT public.api_admin_reverse_settlement(jsonb_build_object('admin_id', '00000000-0000-0000-0000-000000000004', 'pool_id', :'pool', 'reason', 'test correction'));
SELECT pg_temp.eq(public.balance_of('pool:' || :'pool'), 15000::BIGINT, 'pot restored');
SELECT public.api_admin_settle_pool(jsonb_build_object('admin_id', '00000000-0000-0000-0000-000000000004', 'pool_id', :'pool'));
SELECT pg_temp.eq((public.api_me('{"user_id":"00000000-0000-0000-0000-000000000002"}') ->> 'balance')::BIGINT, 102500::BIGINT, 'winner after resettle');

-- ledger is append-only and transactions must balance
SELECT pg_temp.expect_fail($q$ UPDATE public.ledger_entries SET amount_ugx = 1 $q$, 'append-only');
SELECT pg_temp.expect_fail($q$ INSERT INTO public.ledger_entries (txn_id, account, amount_ugx, kind) VALUES (gen_random_uuid(), 'platform', 5, 'prize'); SET CONSTRAINTS ALL IMMEDIATE $q$, 'does not balance');

-- groups and a private pool (needs 10 upcoming matches: too few left, so it is refused)
SELECT public.api_create_group('{"user_id":"00000000-0000-0000-0000-000000000001","name":"Ntinda Ballers"}') AS g \gset
SELECT public.api_join_group(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'code', :'g'::JSONB ->> 'invite_code'));
SELECT pg_temp.eq(jsonb_array_length(public.api_group(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'group_id', :'g'::JSONB ->> 'id')) -> 'members'), 2, 'members');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_create_private_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000001', 'group_id', %L, 'game_week_id', 'w20990101', 'entry_fee', 3000)) $q$, :'g'::JSONB ->> 'id'), 'at least 10');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_create_private_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'group_id', %L, 'game_week_id', 'w20990101', 'entry_fee', 3000)) $q$, :'g'::JSONB ->> 'id'), 'owner');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000003', 'pool_id', %L)) $q$, gen_random_uuid()), 'not found');

-- admin tools: game week, hand-added matches, hand-made public pools, refund, settings
\set A '00000000-0000-0000-0000-000000000004'
SELECT pg_temp.expect_fail($q$ SELECT public.api_admin_save_game_week(jsonb_build_object('admin_id', '00000000-0000-0000-0000-000000000001', 'name', 'Nope', 'starts_at', now(), 'ends_at', now() + interval '1 day')) $q$, 'Admins only');
SELECT public.api_admin_save_game_week(jsonb_build_object('admin_id', :'A', 'name', 'Cup week', 'starts_at', now() + interval '20 days', 'ends_at', now() + interval '27 days')) AS gw \gset
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_save_game_week(jsonb_build_object('admin_id', %L, 'name', 'Twice', 'starts_at', now() + interval '20 days', 'ends_at', now() + interval '22 days')) $q$, :'A'), 'already exists');
SELECT public.api_admin_save_fixture(jsonb_build_object('admin_id', :'A', 'game_week_id', :'gw'::JSONB ->> 'id', 'home', 'Cup Home ' || i, 'away', 'Cup Away ' || i,
  'kickoff_at', now() + interval '21 days' + i * interval '1 hour')) FROM generate_series(1, 21) i;
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_save_fixture(jsonb_build_object('admin_id', %L, 'game_week_id', %L, 'home', 'A team', 'away', 'B team', 'kickoff_at', now() + interval '40 days')) $q$, :'A', :'gw'::JSONB ->> 'id'), 'must fall inside');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_save_fixture(jsonb_build_object('admin_id', %L, 'game_week_id', %L, 'home', 'Same', 'away', 'same', 'kickoff_at', now() + interval '21 days')) $q$, :'A', :'gw'::JSONB ->> 'id'), 'cannot play itself');
SELECT id AS cupfx FROM public.fixtures WHERE home_team = 'Cup Home 1' \gset
SELECT public.api_admin_save_fixture(jsonb_build_object('admin_id', :'A', 'id', :'cupfx', 'game_week_id', :'gw'::JSONB ->> 'id', 'home', 'Cup Home One', 'away', 'Cup Away 1', 'kickoff_at', now() + interval '21 days'));
SELECT pg_temp.eq((SELECT home_team FROM public.fixtures WHERE id = :'cupfx'), 'Cup Home One', 'fixture edited');
SELECT jsonb_agg(id ORDER BY kickoff_at) AS cup19 FROM (SELECT id, kickoff_at FROM public.fixtures WHERE game_week_id = :'gw'::JSONB ->> 'id' ORDER BY kickoff_at LIMIT 19) x \gset
SELECT jsonb_agg(id ORDER BY kickoff_at) AS cup20 FROM (SELECT id, kickoff_at FROM public.fixtures WHERE game_week_id = :'gw'::JSONB ->> 'id' ORDER BY kickoff_at LIMIT 20) x \gset
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_create_public_pools(jsonb_build_object('admin_id', %L, 'game_week_id', %L, 'fixture_ids', %L::JSONB, 'levels', '[1000]'::JSONB)) $q$, :'A', :'gw'::JSONB ->> 'id', :'cup19'), 'at least 20');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_create_public_pools(jsonb_build_object('admin_id', %L, 'game_week_id', %L, 'fixture_ids', %L::JSONB, 'levels', '[1234]'::JSONB)) $q$, :'A', :'gw'::JSONB ->> 'id', :'cup20'), 'published list');
SELECT public.api_admin_create_public_pools(jsonb_build_object('admin_id', :'A', 'game_week_id', :'gw'::JSONB ->> 'id', 'fixture_ids', :'cup20'::JSONB, 'levels', '[1000, 2000]'::JSONB)) AS made \gset
-- UGX 20,000 / 50,000: the admin chooses up to 10 / 5 matches
SELECT jsonb_agg(id) AS pick5 FROM (SELECT id FROM public.fixtures WHERE game_week_id = :'gw'::JSONB ->> 'id' ORDER BY kickoff_at DESC LIMIT 5) x \gset
SELECT jsonb_agg(id) AS pick10 FROM (SELECT id FROM public.fixtures WHERE game_week_id = :'gw'::JSONB ->> 'id' ORDER BY kickoff_at DESC LIMIT 10) x \gset
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_create_public_pools(jsonb_build_object('admin_id', %L, 'game_week_id', %L, 'fixture_ids', %L::JSONB, 'levels', '[50000]'::JSONB)) $q$, :'A', :'gw'::JSONB ->> 'id', :'pick10'), 'UGX 50,000 pools take at most 5 matches');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_create_public_pools(jsonb_build_object('admin_id', %L, 'game_week_id', %L, 'fixture_ids', %L::JSONB, 'levels', '[20000]'::JSONB)) $q$, :'A', :'gw'::JSONB ->> 'id', :'cup20'), 'at most 10');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_create_public_pools(jsonb_build_object('admin_id', %L, 'game_week_id', %L, 'fixture_ids', %L::JSONB, 'levels', '[1000, 20000]'::JSONB)) $q$, :'A', :'gw'::JSONB ->> 'id', :'pick10'), 'at least 20');
SELECT public.api_admin_create_public_pools(jsonb_build_object('admin_id', :'A', 'game_week_id', :'gw'::JSONB ->> 'id', 'fixture_ids', :'pick5'::JSONB, 'levels', '[50000]'::JSONB)) AS made50 \gset
SELECT pg_temp.eq((SELECT count(*) FROM public.pool_fixtures WHERE pool_id = (:'made50'::JSONB -> 'pools' ->> 0)::UUID AND fixture_id IN (SELECT (jsonb_array_elements_text(:'pick5'::JSONB))::BIGINT))::INT, 5, 'admin UGX 50,000 pool has the 5 chosen matches');
SELECT pg_temp.eq((SELECT name FROM public.pools WHERE id = (:'made50'::JSONB -> 'pools' ->> 0)::UUID), 'Cup week · UGX 50,000', 'UGX 50,000 pool name');
SELECT public.api_admin_create_public_pools(jsonb_build_object('admin_id', :'A', 'game_week_id', :'gw'::JSONB ->> 'id', 'fixture_ids', :'pick10'::JSONB, 'levels', '[20000]'::JSONB)) AS made20 \gset
SELECT pg_temp.eq((SELECT count(*) FROM public.pool_fixtures WHERE pool_id = (:'made20'::JSONB -> 'pools' ->> 0)::UUID)::INT, 10, 'admin UGX 20,000 pool has 10 matches');
SELECT pg_temp.eq(jsonb_array_length(:'made'::JSONB -> 'pools'), 2, 'two hand-made pools');
SELECT :'made'::JSONB -> 'pools' ->> 0 AS cup \gset
SELECT pg_temp.eq((SELECT name FROM public.pools WHERE id = :'cup'), 'Cup week · 20 of 21 matches · UGX 1,000', 'subset pool name');
SELECT pg_temp.eq((SELECT count(*) FROM public.pool_fixtures WHERE pool_id = :'cup')::INT, 20, 'pool matches');
SELECT jsonb_object_agg(fixture_id, 'D') AS cuppicks FROM public.pool_fixtures WHERE pool_id = :'cup' \gset
SELECT (public.api_me('{"user_id":"00000000-0000-0000-0000-000000000002"}') ->> 'balance')::BIGINT AS bal3 \gset
SELECT public.api_enter_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'pool_id', :'cup', 'picks', :'cuppicks'::JSONB));
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_refund_pool(jsonb_build_object('admin_id', %L, 'pool_id', %L, 'reason', 'Cup cancelled')) $q$, :'A', :'cup'), 'Suspend the pool');
SELECT public.api_admin_suspend_pool(jsonb_build_object('admin_id', :'A', 'pool_id', :'cup', 'suspended', true));
SELECT public.api_admin_refund_pool(jsonb_build_object('admin_id', :'A', 'pool_id', :'cup', 'reason', 'Cup cancelled'));
SELECT pg_temp.eq((public.api_me('{"user_id":"00000000-0000-0000-0000-000000000002"}') ->> 'balance')::BIGINT, :'bal3'::BIGINT, 'entry refunded');
SELECT pg_temp.eq(public.pool_state(:'cup'), 'refunded', 'refunded state');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_refund_pool(jsonb_build_object('admin_id', %L, 'pool_id', %L, 'reason', 'Again please')) $q$, :'A', :'cup'), 'already settled');
SELECT pg_temp.eq((SELECT sum(amount_ugx) FROM public.ledger_entries)::BIGINT, 0::BIGINT, 'ledger still sums to zero');
SELECT public.api_admin_update_settings(jsonb_build_object('admin_id', :'A', 'values', '{"min_fixtures": 15, "platform_fee_bps": 500}'::JSONB)) AS st \gset
SELECT pg_temp.eq((:'st'::JSONB ->> 'min_fixtures')::INT, 15, 'setting saved');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_update_settings(jsonb_build_object('admin_id', %L, 'values', '{"real_money_enabled": 1}'::JSONB)) $q$, :'A'), 'cannot be changed');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_admin_update_settings(jsonb_build_object('admin_id', %L, 'values', '{"lock_lead_minutes": 500}'::JSONB)) $q$, :'A'), 'between 0 and 120');
SELECT public.api_admin_update_settings(jsonb_build_object('admin_id', :'A', 'values', '{"min_fixtures": 20, "platform_fee_bps": 0}'::JSONB));

-- leaderboards: only your own tickets, standings with points, pick totals
SELECT public.api_state('{"user_id":"00000000-0000-0000-0000-000000000003"}') AS st3 \gset
SELECT pg_temp.eq((SELECT count(*) FROM jsonb_array_elements(:'st3'::JSONB -> 'tickets') t WHERE t ->> 'pool_id' = :'pool')::INT, 1, 'only own ticket in state');
SELECT pg_temp.eq((SELECT jsonb_array_length(x -> 'board') FROM jsonb_array_elements(:'st3'::JSONB -> 'pools') x WHERE x ->> 'id' = :'pool'), 3, 'board has every ticket');
SELECT pg_temp.eq((SELECT bool_or(b ? 'picks') FROM jsonb_array_elements(:'st3'::JSONB -> 'pools') x, jsonb_array_elements(x -> 'board') b WHERE x ->> 'id' = :'pool'), false, 'board has no picks');
SELECT pg_temp.eq((SELECT (b ->> 'points')::INT FROM jsonb_array_elements(:'st3'::JSONB -> 'pools') x, jsonb_array_elements(x -> 'board') b WHERE x ->> 'id' = :'pool' AND (b ->> 'rank')::INT = 1 LIMIT 1), 15, 'top points');
SELECT pg_temp.eq((SELECT x -> 'pick_counts' IS NOT NULL FROM jsonb_array_elements(:'st3'::JSONB -> 'pools') x WHERE x ->> 'id' = :'pool'), true, 'pick totals');

-- group settings and admin group tools
SELECT public.api_update_group(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000001', 'group_id', :'g'::JSONB ->> 'id', 'name', 'Ntinda Ballers FC', 'approval_required', true));
SELECT pg_temp.eq((SELECT name FROM public.groups WHERE id = (:'g'::JSONB ->> 'id')::UUID), 'Ntinda Ballers FC', 'group renamed');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_update_group(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'group_id', %L, 'name', 'Mine now')) $q$, :'g'::JSONB ->> 'id'), 'Only the group owner');
SELECT public.api_report(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'target_type', 'group', 'target_id', :'g'::JSONB ->> 'id', 'reason', 'Spam invites'));
SELECT public.api_admin_groups(jsonb_build_object('admin_id', :'A')) AS ag \gset
SELECT pg_temp.eq((:'ag'::JSONB -> 'reports' -> 0 ->> 'target_name'), 'Ntinda Ballers FC', 'report lists the group');
SELECT pg_temp.expect_fail($q$ SELECT public.api_admin_groups('{"admin_id":"00000000-0000-0000-0000-000000000001"}') $q$, 'Admins only');
SELECT public.api_admin_resolve_report(jsonb_build_object('admin_id', :'A', 'report_id', :'ag'::JSONB -> 'reports' -> 0 ->> 'id', 'action', 'suspend'));
SELECT pg_temp.eq((SELECT suspended_at IS NOT NULL FROM public.groups WHERE id = (:'g'::JSONB ->> 'id')::UUID), true, 'group suspended by report');
SELECT public.api_admin_set_group_suspended(jsonb_build_object('admin_id', :'A', 'group_id', :'g'::JSONB ->> 'id', 'suspended', false));
SELECT pg_temp.eq((SELECT suspended_at IS NULL FROM public.groups WHERE id = (:'g'::JSONB ->> 'id')::UUID), true, 'group restored');

-- automatic results: feed results 4 hours old confirm, then a pool with all results in settles itself
SELECT public.api_sync_fixtures(jsonb_build_object('provider', 'test', 'fixtures', (SELECT jsonb_agg(jsonb_build_object('providerRef', 'auto:' || i, 'gwId', 'w20990101', 'home', 'Auto H' || i, 'away', 'Auto A' || i,
  'kickoff', (extract(epoch FROM now() - interval '4 hours') * 1000)::BIGINT, 'status', 'final', 'result90', jsonb_build_object('home', 1, 'away', 0))) FROM generate_series(1, 2) i)));
INSERT INTO public.pools (game_week_id, kind, name, entry_fee_ugx) VALUES ('w20990101', 'public', 'Auto pool', 1000) RETURNING id AS autopool \gset
INSERT INTO public.pool_fixtures SELECT :'autopool', id FROM public.fixtures WHERE provider_ref LIKE 'auto:%';
SELECT public.api_auto_results('{}') AS ar \gset
SELECT pg_temp.eq((:'ar'::JSONB ->> 'confirmed')::INT >= 2, true, 'feed results auto-confirmed');
SELECT pg_temp.eq(public.pool_state(:'autopool'), 'settled', 'pool auto-settled');
SELECT pg_temp.eq((SELECT count(*) FROM public.fixtures WHERE result_source = 'admin' AND result_confirmed_at IS NULL)::INT, 0, 'admin results untouched');

-- read endpoints run
SELECT jsonb_array_length(public.api_pools('{"user_id":"00000000-0000-0000-0000-000000000001"}')) AS pools,
       jsonb_array_length(public.api_my_tickets('{"user_id":"00000000-0000-0000-0000-000000000001"}')) AS tickets,
       jsonb_array_length(public.api_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000001', 'pool_id', :'pool')) -> 'leaderboard') AS board,
       public.api_admin_overview('{"admin_id":"00000000-0000-0000-0000-000000000004"}') ->> 'platform_balance' AS platform;

-- matchday: stored from the feed, kept when a later feed omits it, returned by api_state
SELECT public.api_sync_fixtures(jsonb_build_object('provider', 'test', 'fixtures', jsonb_build_array(
  jsonb_build_object('providerRef', 'md:1', 'gwId', 'w20990101', 'home', 'MD Home', 'away', 'MD Away', 'kickoff', 4070908800000, 'status', 'scheduled', 'matchday', 15),
  jsonb_build_object('providerRef', 'md:2', 'gwId', 'w20990101', 'home', 'KO Home', 'away', 'KO Away', 'kickoff', 4070908800000, 'status', 'scheduled', 'matchday', 'Final'))));
SELECT pg_temp.eq((SELECT matchday FROM public.fixtures WHERE provider_ref = 'md:1')::INT, 15, 'matchday stored');
SELECT pg_temp.eq((SELECT matchday FROM public.fixtures WHERE provider_ref = 'md:2')::INT, NULL, 'non-numeric matchday ignored');
SELECT public.api_sync_fixtures(jsonb_build_object('provider', 'test', 'fixtures', jsonb_build_array(
  jsonb_build_object('providerRef', 'md:1', 'gwId', 'w20990101', 'home', 'MD Home', 'away', 'MD Away', 'kickoff', 4070908800000, 'status', 'scheduled'))));
SELECT pg_temp.eq((SELECT matchday FROM public.fixtures WHERE provider_ref = 'md:1')::INT, 15, 'matchday kept when feed omits it');
SELECT pg_temp.eq((SELECT (x ->> 'matchday')::INT FROM jsonb_array_elements(public.api_state('{}') -> 'fixtures') x WHERE x ->> 'ref' = 'md:1'), 15, 'api_state returns matchday');

-- browsers cannot call functions or write
SET ROLE authenticated;
SELECT pg_temp.eq(has_function_privilege('public.api_enter_pool(jsonb)', 'execute'), false, 'browser cannot execute api');
SELECT pg_temp.eq(has_function_privilege('public.api_admin_refund_pool(jsonb)', 'execute'), false, 'browser cannot run admin tools');
RESET ROLE;
SELECT pg_temp.eq(has_table_privilege('authenticated', 'public.ledger_entries', 'insert'), false, 'browser cannot insert ledger');
SELECT 'ALL DB TESTS PASSED' AS result;
