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
SELECT pg_temp.eq((:'sync'::JSONB ->> 'pools_created')::INT, 6, 'six public pools');
SELECT pg_temp.eq((:'sync'::JSONB ->> 'fixtures_created')::INT, 22, 'fixtures created');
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

-- groups and a private pool (needs 20 upcoming matches: too few left, so it is refused)
SELECT public.api_create_group('{"user_id":"00000000-0000-0000-0000-000000000001","name":"Ntinda Ballers"}') AS g \gset
SELECT public.api_join_group(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'code', :'g'::JSONB ->> 'invite_code'));
SELECT pg_temp.eq(jsonb_array_length(public.api_group(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'group_id', :'g'::JSONB ->> 'id')) -> 'members'), 2, 'members');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_create_private_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000001', 'group_id', %L, 'game_week_id', 'w20990101', 'entry_fee', 3000)) $q$, :'g'::JSONB ->> 'id'), 'at least 20');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_create_private_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000002', 'group_id', %L, 'game_week_id', 'w20990101', 'entry_fee', 3000)) $q$, :'g'::JSONB ->> 'id'), 'owner');
SELECT pg_temp.expect_fail(format($q$ SELECT public.api_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000003', 'pool_id', %L)) $q$, gen_random_uuid()), 'not found');

-- read endpoints run
SELECT jsonb_array_length(public.api_pools('{"user_id":"00000000-0000-0000-0000-000000000001"}')) AS pools,
       jsonb_array_length(public.api_my_tickets('{"user_id":"00000000-0000-0000-0000-000000000001"}')) AS tickets,
       jsonb_array_length(public.api_pool(jsonb_build_object('user_id', '00000000-0000-0000-0000-000000000001', 'pool_id', :'pool')) -> 'leaderboard') AS board,
       public.api_admin_overview('{"admin_id":"00000000-0000-0000-0000-000000000004"}') ->> 'platform_balance' AS platform;

-- browsers cannot call functions or write
SET ROLE authenticated;
SELECT pg_temp.eq(has_function_privilege('public.api_enter_pool(jsonb)', 'execute'), false, 'browser cannot execute api');
RESET ROLE;
SELECT pg_temp.eq(has_table_privilege('authenticated', 'public.ledger_entries', 'insert'), false, 'browser cannot insert ledger');
SELECT 'ALL DB TESTS PASSED' AS result;
